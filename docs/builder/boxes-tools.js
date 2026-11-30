import { tileAt } from "./area-tools.js";
import { imageryTemplate, passesThreshold, subGridSize, tileFractionToLonLat } from "./results-tools.js";

export const TILE_PIXELS = 256;

export const DRAG_PIXELS = 6;

export function projectTiles(rows, thresholdPercent) {
  const size = subGridSize(rows);
  const tiles = new Map();
  const mapped = new Set();
  for (const row of rows) {
    if (!tiles.has(row.task_id)) {
      tiles.set(row.task_id, { id: row.task_id, x: row.tile_x, y: row.tile_y, zoom: row.tile_z, template: imageryTemplate(row), size, cells: [] });
    }
    if (row.total_count > 0) mapped.add(row.task_id);
    if (passesThreshold(row, thresholdPercent)) tiles.get(row.task_id).cells.push(row.task_partition_index);
  }
  return { tiles: [...tiles.values()].map((tile) => ({ ...tile, cells: tile.cells.toSorted((a, b) => a - b) })), mapped };
}

export function keptTiles(rows, thresholdPercent, { allMapped = false } = {}) {
  const { tiles, mapped } = projectTiles(rows, thresholdPercent);
  const listed = tiles.filter((tile) => tile.cells.length > 0 || (allMapped && mapped.has(tile.id)));
  return listed.toSorted((a, b) => Number(b.cells.length > 0) - Number(a.cells.length > 0));
}

export function withSavedTiles(listed, all, saved) {
  const ids = new Set(listed.map((tile) => tile.id));
  const wanted = (tile) => !ids.has(tile.id) && ((saved?.objects?.[tile.id]?.length ?? 0) > 0 || tile.id === saved?.tile || (saved?.viewed ?? []).includes(tile.id));
  return [...listed, ...all.filter(wanted)];
}

export function isOutsideImage(status, body) {
  return status === 404 && body.includes("outside bounds");
}

export function detailTiles(tile, levels) {
  const count = 2 ** levels;
  return Array.from({ length: count * count }, (_, index) => {
    const [column, row] = [index % count, Math.floor(index / count)];
    const url = tile.template.replace("{z}", tile.zoom + levels).replace("{x}", tile.x * count + column).replace("{y}", tile.y * count + row);
    return { url, left: column * TILE_PIXELS, top: row * TILE_PIXELS };
  });
}

export function detailImage(tile, levels) {
  const scale = 2 ** levels;
  if (!tile.template.includes("{y}@1x") || scale > 4) return { url: detailTiles(tile, 0)[0].url, pixels: TILE_PIXELS };
  return { url: detailTiles({ ...tile, template: tile.template.replace("{y}@1x", `{y}@${scale}x`) }, 0)[0].url, pixels: TILE_PIXELS * scale };
}

export function cellRectangle(cell, size, pixels) {
  const side = pixels / size;
  const [left, top] = [(cell % size) * side, Math.floor(cell / size) * side];
  return [left, top, left + side, top + side];
}

export function markedAreaEdges(cells, size, pixels) {
  const marked = new Set(cells);
  const edges = [];
  for (const cell of cells) {
    const [left, top, right, bottom] = cellRectangle(cell, size, pixels);
    const column = cell % size;
    if (!marked.has(cell - size)) edges.push([[left, top], [right, top]]);
    if (!marked.has(cell + size)) edges.push([[left, bottom], [right, bottom]]);
    if (column === 0 || !marked.has(cell - 1)) edges.push([[left, top], [left, bottom]]);
    if (column === size - 1 || !marked.has(cell + 1)) edges.push([[right, top], [right, bottom]]);
  }
  return edges;
}

export function maskBox(mask, width, height) {
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
  }
  return right < 0 ? null : [left, top, right + 1, bottom + 1];
}

export function savedObjectsKey(rows) {
  const project = rows[0]?.project_internal_id;
  if (project === undefined || project === null) throw new Error("The results have no project_internal_id column, so the objects cannot be saved for this project.");
  return `box-helper-objects:${project}`;
}

export function legacyKeys(keys, key) {
  return keys.filter((stored) => stored === key || stored.startsWith(`${key}:`));
}

export function mergedSaves(saves) {
  if (saves.length === 0) return null;
  const size = (save) => Object.values(save.objects ?? {}).reduce((sum, list) => sum + list.length, 0);
  const largest = saves.reduce((best, save) => (size(save) > size(best) ? save : best));
  const objects = {};
  for (const save of saves) {
    for (const [id, list] of Object.entries(save.objects ?? {})) if (!(id in objects) || list.length > objects[id].length) objects[id] = list;
  }
  return { ...largest, objects, viewed: [...new Set(saves.flatMap((save) => save.viewed ?? []))] };
}

export function remembered(map, key, create) {
  if (!map.has(key)) {
    const value = create();
    value.catch(() => {
      if (map.get(key) === value) map.delete(key);
    });
    map.set(key, value);
  }
  return map.get(key);
}

export function areaObjectsKey(template, zoom, fileName) {
  return `box-helper-objects:area:${zoom}:${fileName}:${template}`;
}

export function parseTileTemplate(text) {
  const template = text.trim();
  if (!/^https:\/\//.test(template) || !["{z}", "{x}", "{y}"].every((part) => template.includes(part))) throw new Error("Paste a tile URL that starts with https:// and contains {z}, {x} and {y}.");
  return template;
}

export const MAX_AREA_TILES = 5000;
const MAX_BOUNDING_TILES = 100 * MAX_AREA_TILES;

function boundingTileCount(ring, zoom) {
  const [west, south, east, north] = ring.reduce(([w, s, e, n], [longitude, latitude]) => [Math.min(w, longitude), Math.min(s, latitude), Math.max(e, longitude), Math.max(n, latitude)], [Infinity, Infinity, -Infinity, -Infinity]);
  const northWest = tileAt(west, north, zoom);
  const southEast = tileAt(east, south, zoom);
  return (southEast.x - northWest.x + 1) * (southEast.y - northWest.y + 1);
}

export function areaTiles(geojson, zoom, template, cover) {
  const { shapes } = polygonRings(geojson);
  if (shapes.length === 0) throw new Error("The area file doesn't hold any polygons. Save the area as Polygon or MultiPolygon features in GeoJSON.");
  const tooMany = new Error(`The area covers more than ${MAX_AREA_TILES.toLocaleString("en")} tiles at zoom ${zoom}. Draw a smaller area or choose a lower zoom.`);
  if (shapes.reduce((sum, { ring }) => sum + boundingTileCount(ring, zoom), 0) > MAX_BOUNDING_TILES) throw tooMany;
  const tiles = new Map();
  for (const { ring } of shapes) {
    for (const [x, y] of cover({ type: "Polygon", coordinates: [ring] }, { min_zoom: zoom, max_zoom: zoom })) {
      const id = `${zoom}-${x}-${y}`;
      if (!tiles.has(id)) tiles.set(id, { id, x, y, zoom, template, size: 1, cells: [] });
    }
    if (tiles.size > MAX_AREA_TILES) throw tooMany;
  }
  return [...tiles.values()].toSorted((a, b) => a.y - b.y || a.x - b.x);
}

export function restoredObjects(saved, tiles) {
  const objects = new Map(Object.entries(saved?.objects ?? {}));
  return { objects, viewed: new Set([...(saved?.viewed ?? []), ...(saved?.done ?? [])]), index: Math.max(0, tiles.findIndex((tile) => tile.id === saved?.tile)) };
}

export function labelSettings(entered, saved) {
  const attributeEntered = entered.attribute !== "";
  return {
    objectName: entered.objectName || saved?.objectName || "",
    attribute: attributeEntered ? entered.attribute : saved?.attribute ?? "",
    values: attributeEntered ? entered.values : saved?.values ?? "",
  };
}

export function keyAction(key, { ctrlKey = false, metaKey = false, altKey = false, shiftKey = false } = {}) {
  if (altKey) return null;
  if (ctrlKey || metaKey) return key.toLowerCase() === "z" && !shiftKey ? "undo" : null;
  return { ArrowLeft: "previous", ArrowRight: "next", z: "undo", Z: "undo", d: "tool", D: "tool", Escape: "review", l: "label", L: "label", e: "map-edit", E: "map-edit", Delete: "map-delete", Backspace: "map-delete", "+": "zoom-in", "=": "zoom-in", "-": "zoom-out", 0: "zoom-fit" }[key] ?? null;
}

export function valueSummary(list, counts, target) {
  const top = counts.indexOf(Math.max(...counts));
  return `Most common: ${list[top]}, ${counts[top].toLocaleString("en")}\u00a0of\u00a0${target.toLocaleString("en")}`;
}

export function valueForKey(key, list) {
  return /^[1-9]$/.test(key) ? list[Number(key) - 1] ?? null : null;
}

export function datasetCounts(tiles, objects) {
  const counts = tiles.map((tile) => objects.get(tile.id)?.length ?? 0);
  return { objects: counts.reduce((sum, count) => sum + count, 0), tilesWithObjects: counts.filter((count) => count > 0).length, tiles: tiles.length };
}

export function attributeValues(text) {
  return [...new Set(text.split(",").map((value) => value.trim()).filter(Boolean))];
}

export function repeatedValue(text) {
  const list = text.split(",").map((value) => value.trim()).filter(Boolean);
  return list.find((value, index) => list.indexOf(value) !== index) ?? null;
}

export function renamedValue(before, after) {
  if (before.length !== after.length) return null;
  const changed = before.flatMap((value, index) => (value === after[index] ? [] : [index]));
  if (changed.length !== 1 || before.includes(after[changed[0]])) return null;
  return { from: before[changed[0]], to: after[changed[0]] };
}

export function renameLabels(labels, undoRecords, { from, to }) {
  const oldValues = undoRecords.flatMap((record) => (record.kind === "value" ? record.items : []));
  const moved = labels.filter((label) => label.value === from);
  if (moved.length > 0 && [...labels, ...oldValues].some((item) => item.value === to)) return null;
  for (const item of [...moved, ...oldValues.filter((old) => old.value === from)]) item.value = to;
  return moved;
}

export function valueCounts(tiles, objects, values) {
  const all = tiles.flatMap((tile) => objects.get(tile.id) ?? []);
  return values.map((value) => all.filter((object) => object.value === value).length);
}

export function objectsWithoutValue(tiles, objects, values) {
  return tiles.flatMap((tile) => objects.get(tile.id) ?? []).filter((object) => !values.includes(object.value)).length;
}

function ringBounds(ring) {
  const xs = ring.map(([x]) => x);
  const ys = ring.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function sameLabel(first, second) {
  const [ax1, ay1, ax2, ay2] = ringBounds(first);
  const [bx1, by1, bx2, by2] = ringBounds(second);
  const overlap = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1)) * Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const union = (ax2 - ax1) * (ay2 - ay1) + (bx2 - bx1) * (by2 - by1) - overlap;
  return union > 0 && overlap / union >= 0.9;
}

export function tilesFileViewed(geojson) {
  const features = geojson?.type === "FeatureCollection" && Array.isArray(geojson.features) ? geojson.features : [];
  const seen = (properties) => properties?.viewed ?? properties?.done;
  const isTiles = features.length > 0 && features.every(({ properties }) => typeof properties?.tile_id === "string" && typeof properties.labels === "number" && typeof seen(properties) === "boolean");
  return isTiles ? features.filter(({ properties }) => seen(properties)).map(({ properties }) => properties.tile_id) : null;
}

export function tilesGeojson(tiles, objects, viewed, levels) {
  const { features } = tileGrid(tiles, objects, new Set(), viewed);
  return { type: "FeatureCollection", imagery_url: tiles[0]?.template, features: features.map(({ geometry, properties }, index) => ({ type: "Feature", geometry, properties: { tile_id: properties.tile_id, labels: objects.get(properties.tile_id)?.length ?? 0, viewed: properties.viewed, ...detailImage(tiles[index], levels) } })) };
}

export function keptSettings(attribute, values, labels) {
  if (attribute && !LABEL_PROPERTIES.includes(attribute)) return { attribute, values };
  const valued = labels.some((label) => label.value !== undefined);
  return { attribute: valued || attribute || values.length > 0 ? "value" : "", values };
}

export function fileAttribute(geojson, fieldAttribute) {
  if (typeof geojson.object_name === "string" && typeof geojson.attribute === "string") return geojson.attribute;
  return LABEL_PROPERTIES.includes(fieldAttribute) ? "" : fieldAttribute;
}

export function fileSettings(geojson, shapes) {
  if (typeof geojson.object_name === "string") return { objectName: geojson.object_name, attribute: geojson.attribute ?? "", values: (geojson.values ?? []).join(", ") };
  const properties = shapes.map((shape) => shape.properties);
  if (properties.length === 0 || !properties.every((entry) => typeof entry.tile_id === "string")) return { objectName: "", attribute: "", values: "" };
  const objectName = properties.find((entry) => typeof entry.object_name === "string")?.object_name ?? "";
  const attributes = [...new Set(properties.flatMap((entry) => Object.keys(entry).filter((key) => !LABEL_PROPERTIES.includes(key))))];
  if (attributes.length !== 1) return { objectName, attribute: "", values: "" };
  const [attribute] = attributes;
  const values = [...new Set(properties.map((entry) => entry[attribute]).filter((value) => value !== null && value !== undefined).map(String))];
  return { objectName, attribute, values: values.join(", ") };
}

export const HAND_DRAWN = "drawn by hand";

export function mergedSelection(current, found, mode, keyOf = (item) => item.object) {
  const unique = (items) => [...new Map(items.map((item) => [keyOf(item), item])).values()];
  if (mode === "replace") return unique(found);
  const selected = new Set(current.map(keyOf));
  if (mode === "toggle" && found.length > 0 && found.every((item) => selected.has(keyOf(item)))) {
    const removed = new Set(found.map(keyOf));
    return current.filter((item) => !removed.has(keyOf(item)));
  }
  return unique([...current, ...found]);
}

export function setStep(tiles, set, index, direction) {
  const ids = new Set(set);
  const indexes = tiles.flatMap((tile, place) => (ids.has(tile.id) ? [place] : []));
  return (direction > 0 ? indexes.find((place) => place > index) : indexes.findLast((place) => place < index)) ?? null;
}

export function keepsDrawnShape(object) {
  return object.source === HAND_DRAWN || object.drawn === true;
}

export function namesOtherImagery(geojson, template) {
  return typeof geojson.imagery_url === "string" && Boolean(template) && geojson.imagery_url !== template;
}

export function labelledTiles(listed, objects, template) {
  const ids = new Set(listed.map((tile) => tile.id));
  const outsideIds = [...objects.keys()].filter((id) => !ids.has(id) && objects.get(id).length > 0);
  const outside = outsideIds.map(tileFromId).filter(Boolean);
  const unplaced = outsideIds.filter((id) => !tileFromId(id)).reduce((sum, id) => sum + objects.get(id).length, 0);
  return { tiles: [...listed.filter((tile) => objects.get(tile.id)?.length > 0), ...outside.map((tile) => ({ ...tile, template, size: 1, cells: [] }))], unplaced };
}

function tileFromId(id) {
  const match = /^(\d+)-(\d+)-(\d+)$/.exec(id ?? "");
  return match && { id, zoom: Number(match[1]), x: Number(match[2]), y: Number(match[3]) };
}

export function placedLabels({ shapes, tiles, objects, fileName, attribute, pixels, clip, shapesOf }) {
  const listed = new Set(tiles.map((tile) => tile.id));
  const placed = new Map([...objects].map(([id, list]) => [id, list.filter((object) => object.source !== fileName)]));
  const counts = { count: 0, repeated: 0, unlisted: 0 };
  for (const { ring, properties } of shapes) {
    const named = tileFromId(properties.tile_id);
    const ownTile = named?.zoom === tiles[0]?.zoom ? named : null;
    for (const tile of ownTile ? [ownTile] : tiles) {
      const pixelRing = ring.map((point) => lonLatToPixel(tile, point, pixels));
      const outline = clip(pixelRing);
      if (!outline || (!ownTile && !keepsCutLabel(outline, pixelRing))) continue;
      const list = placed.get(tile.id) ?? [];
      if (ownTile && list.some((object) => shapesOf(object).some((shape) => sameLabel(shape, outline)))) {
        counts.repeated += 1;
        continue;
      }
      const value = attribute && properties[attribute] != null ? { value: String(properties[attribute]) } : {};
      placed.set(tile.id, [...list, { outline, source: fileName, ...(properties.source === HAND_DRAWN && { drawn: true }), ...value }]);
      counts.count += 1;
      if (!listed.has(tile.id)) counts.unlisted += 1;
    }
  }
  return { objects: placed, ...counts };
}

export function targetProgress(objectCount, target) {
  return { percent: Math.min(100, (objectCount / target) * 100), reached: objectCount >= target };
}

function signedRingArea(ring) {
  return ring.reduce((sum, [x1, y1], index) => {
    const [x2, y2] = ring[(index + 1) % ring.length];
    return sum + x1 * y2 - x2 * y1;
  }, 0) / 2;
}

export function ringArea(ring) {
  return Math.abs(signedRingArea(ring));
}

export function largestRing(polygons) {
  return polygons.map((polygon) => polygon[0]).reduce((largest, ring) => (ringArea(ring) > ringArea(largest) ? ring : largest));
}

export function isDrag(start, end) {
  return Math.abs(end[0] - start[0]) >= DRAG_PIXELS && Math.abs(end[1] - start[1]) >= DRAG_PIXELS;
}

export function dragBox(start, end, pixels) {
  const clamp = (value) => Math.min(pixels, Math.max(0, value));
  const [x1, x2] = [start[0], end[0]].map(clamp).toSorted((a, b) => a - b);
  const [y1, y2] = [start[1], end[1]].map(clamp).toSorted((a, b) => a - b);
  return [x1, y1, x2, y2];
}

export function boxOutline([x1, y1, x2, y2]) {
  return [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]];
}

export function rotatedBox(hull, pixels = Infinity) {
  const fits = (corners) => corners.flat().every((value) => value >= -0.5 && value <= pixels + 0.5);
  let best = null;
  let bestInside = null;
  for (let index = 0; index < hull.length - 1; index++) {
    const [[x1, y1], [x2, y2]] = [hull[index], hull[index + 1]];
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length === 0) continue;
    const [alongX, alongY] = [(x2 - x1) / length, (y2 - y1) / length];
    const along = hull.map(([x, y]) => x * alongX + y * alongY);
    const across = hull.map(([x, y]) => y * alongX - x * alongY);
    const [start, end, near, far] = [Math.min(...along), Math.max(...along), Math.min(...across), Math.max(...across)];
    const area = (end - start) * (far - near);
    const corners = [[start, near], [end, near], [end, far], [start, far]].map(([a, c]) => [a * alongX - c * alongY, a * alongY + c * alongX]);
    if (!best || area < best.area) best = { area, corners };
    if (fits(corners) && (!bestInside || area < bestInside.area)) bestInside = { area, corners };
  }
  return (bestInside ?? best).corners;
}

export function clampedCorners(corners, pixels) {
  return corners.map((point) => point.map((value) => Math.min(pixels, Math.max(0, value))));
}

export function rectangleFromSide(start, end, point) {
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const [normalX, normalY] = [(start[1] - end[1]) / length, (end[0] - start[0]) / length];
  const depth = (point[0] - start[0]) * normalX + (point[1] - start[1]) * normalY;
  const [shiftX, shiftY] = [normalX * depth, normalY * depth];
  return [start, end, [end[0] + shiftX, end[1] + shiftY], [start[0] + shiftX, start[1] + shiftY], start];
}

function pixelToLonLat(tile, [x, y], pixels) {
  return tileFractionToLonLat(tile.x + x / pixels, tile.y + y / pixels, tile.zoom);
}

export function lonLatToPixel(tile, [longitude, latitude], pixels) {
  const size = 2 ** tile.zoom;
  const x = ((longitude + 180) / 360) * size;
  const y = ((1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) / 2) * size;
  return [(x - tile.x) * pixels, (y - tile.y) * pixels];
}

export function polygonRings(geojson) {
  const features = (geojson.type === "FeatureCollection" ? geojson.features : [geojson]).map((feature) => ({ geometry: feature.geometry ?? feature, properties: feature.properties ?? {} }));
  const polygons = features.filter(({ geometry }) => geometry?.type === "Polygon" || geometry?.type === "MultiPolygon");
  const shapes = polygons.flatMap(({ geometry, properties }) => (geometry.type === "Polygon" ? [geometry.coordinates[0]] : geometry.coordinates.map((polygon) => polygon[0])).map((ring) => ({ ring, properties })));
  const outside = shapes.flatMap(({ ring }) => ring).find(([longitude, latitude]) => Math.abs(longitude) > 180 || Math.abs(latitude) > 90);
  if (outside) throw new Error(`The position ${outside.join(", ")} is outside longitude and latitude. Save the file again in EPSG:4326.`);
  return { shapes, skipped: features.length - polygons.length };
}

export function ringOnTiles(ring, tiles, pixels, clip) {
  return tiles.flatMap((tile) => {
    const pixelRing = ring.map((point) => lonLatToPixel(tile, point, pixels));
    const [minX, minY, maxX, maxY] = ringBounds(pixelRing);
    if (maxX <= 0 || minX >= pixels || maxY <= 0 || minY >= pixels) return [];
    const outline = clip(pixelRing);
    if (!outline) return [];
    const [x1, y1, x2, y2] = ringBounds(outline);
    return isDrag([x1, y1], [x2, y2]) ? [{ tile, outline }] : [];
  });
}

export function keepsCutLabel(cut, whole) {
  return ringArea(cut) >= Math.max(0.1 * ringArea(whole), DRAG_PIXELS ** 2);
}

function lonLatRing(tile, ring, pixels) {
  const lonLat = ring.map((point) => pixelToLonLat(tile, point, pixels));
  return signedRingArea(lonLat) < 0 ? lonLat.toReversed() : lonLat;
}

const FEATURE_OUTPUTS = { segment: "outline", obb: "rotated box" };

function pixelRing({ outline, corners }, mode) {
  return mode === "segment" || !corners ? outline : [...corners, corners[0]];
}

export const LABEL_PROPERTIES = ["tile_id", "image", "object_name", "output", "source", "marked_cells", "imagery_url"];

export function labelsGeojson(tiles, objects, { mode, objectName, attribute, values = [], pixels }) {
  const features = tiles.flatMap((tile) =>
    (objects.get(tile.id) ?? []).map((object) => ({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [lonLatRing(tile, pixelRing(object, mode), pixels)] },
      properties: { tile_id: tile.id, object_name: objectName, ...(attribute && { [attribute]: object.value }), output: FEATURE_OUTPUTS[mode], source: keepsDrawnShape(object) ? HAND_DRAWN : object.source, marked_cells: tile.cells.length, imagery_url: tile.template },
    })));
  return { type: "FeatureCollection", imagery_url: tiles[0]?.template, object_name: objectName, ...(attribute && { attribute, values }), features };
}

export function markedAreaLines(tiles) {
  const features = tiles.filter((tile) => tile.cells.length > 0).map((tile) => ({ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: markedAreaEdges(tile.cells, tile.size, 1).map((edge) => edge.map((point) => pixelToLonLat(tile, point, 1))) } }));
  return { type: "FeatureCollection", features };
}

export function belowShareCells(tiles) {
  const features = tiles.map((tile) => {
    const passed = new Set(tile.cells);
    const size = passed.size === 0 ? 1 : tile.size;
    const rings = Array.from({ length: size ** 2 }, (_, cell) => cell).filter((cell) => !passed.has(cell)).map((cell) => {
      const [left, top, right, bottom] = cellRectangle(cell, size, 1);
      return [[[left, top], [left, bottom], [right, bottom], [right, top], [left, top]].map((point) => pixelToLonLat(tile, point, 1))];
    });
    return { type: "Feature", properties: {}, geometry: { type: "MultiPolygon", coordinates: rings } };
  });
  return { type: "FeatureCollection", features: features.filter((feature) => feature.geometry.coordinates.length > 0) };
}

export function tileGrid(tiles, objects, listed, viewed = new Set()) {
  const features = tiles.map((tile, index) => {
    const corners = [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]].map((corner) => pixelToLonLat(tile, corner, 1));
    return { type: "Feature", geometry: { type: "Polygon", coordinates: [corners] }, properties: { index, tile_id: tile.id, listed: listed.has(tile.id), labelled: (objects.get(tile.id)?.length ?? 0) > 0, viewed: viewed.has(tile.id) } };
  });
  return { type: "FeatureCollection", features };
}
