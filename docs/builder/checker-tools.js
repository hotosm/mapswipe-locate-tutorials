import { LABEL_PROPERTIES, ringArea } from "./boxes-tools.js";

export const TARGET_OBJECTS = 1000;
export const SPREAD_TILES = 1000;
export const MINIMUM_SPREAD_TILES = 500;
export const NO_TYPE = "(none)";
const POSITION_DEPTH = { LineString: 1, Polygon: 2, MultiLineString: 2, MultiPolygon: 3 };
const LISTED_FEATURE_LIMIT = 5;

export function parseLabels(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error(`The file isn't valid JSON: ${error.message}`);
  }
}

export function featureList(numbers) {
  const shown = numbers.slice(0, LISTED_FEATURE_LIMIT).join(", ");
  return numbers.length > LISTED_FEATURE_LIMIT ? `${shown} and ${numbers.length - LISTED_FEATURE_LIMIT} more` : shown;
}

function failingFeatureNumbers(features, isBad) {
  return features.flatMap((feature, index) => (isBad(feature, index) ? [index + 1] : []));
}

function checkResult(title, bad, problem) {
  return bad.length === 0 ? { title, ok: true, detail: "", bad } : { title, ok: false, detail: `${problem}: feature ${featureList(bad)}.`, bad };
}

export function collectionCheck(geojson) {
  const title = "A GeoJSON FeatureCollection with features";
  if (geojson?.type !== "FeatureCollection" || !Array.isArray(geojson.features)) {
    return { title, ok: false, detail: `The file's type is ${JSON.stringify(geojson?.type)}; it needs "FeatureCollection" and a features list.` };
  }
  return geojson.features.length > 0 ? { title, ok: true, detail: "" } : { title, ok: false, detail: "The features list is empty." };
}

export function imageryUrlCheck(geojson) {
  const title = "imagery_url at the top of the file";
  const url = geojson.imagery_url;
  if (typeof url !== "string" || url === "") return { title, ok: false, fix: "imagery_url", detail: "imagery_url is missing next to \"type\" and \"features\"." };
  if (!url.startsWith("https://")) return { title, ok: false, fix: "imagery_url", detail: "imagery_url needs to start with https://." };
  const missing = ["{z}", "{x}", "{y}"].filter((part) => !url.includes(part));
  return missing.length === 0 ? { title, ok: true, detail: "" } : { title, ok: false, fix: "imagery_url", detail: `imagery_url is missing ${missing.join(", ")}.` };
}

export function withImageryUrl(geojson, url) {
  const { type, imagery_url: _old, ...rest } = geojson;
  return { type, imagery_url: url.trim(), ...rest };
}

export function linkedFiles(search) {
  const params = new URLSearchParams(search);
  const labels = params.get("labels");
  return labels ? { labels, areas: params.getAll("aoi"), imagery: params.get("imagery"), type: params.get("type") } : null;
}

function positions(geometry) {
  return [geometry.coordinates].flat(POSITION_DEPTH[geometry.type]);
}

const isPosition = (position) => Array.isArray(position) && position.length >= 2 && position.every(Number.isFinite);

export function isWellFormed(feature) {
  const geometry = feature.geometry;
  return geometry?.type in POSITION_DEPTH && Array.isArray(geometry.coordinates) && positions(geometry).every(isPosition);
}

export function shapeCheck(geojson) {
  return checkResult("Boxes, outlines or lines", failingFeatureNumbers(geojson.features, (feature) => !isWellFormed(feature)), "Points, empty or badly nested geometry");
}

function outsideLonLat([longitude, latitude]) {
  return !(Math.abs(longitude) <= 180 && Math.abs(latitude) <= 90);
}

export function lonLatCheck(geojson) {
  const title = "Longitude and latitude, EPSG:4326";
  const name = geojson.crs?.properties?.name;
  if (name && !/(CRS84|EPSG::?4326)$/.test(name)) return { title, ok: false, detail: `The file declares ${name}; save it in EPSG:4326.` };
  const bad = failingFeatureNumbers(geojson.features, (feature) => isWellFormed(feature) && positions(feature.geometry).some(outsideLonLat));
  return checkResult(title, bad, "Coordinates outside longitude and latitude");
}

export function isMappable(feature) {
  return isWellFormed(feature) && !positions(feature.geometry).some(outsideLonLat);
}

const named = (feature) => typeof feature.properties?.object_name === "string" && feature.properties.object_name.trim() !== "";

export function objectNameCheck(geojson) {
  const result = checkResult("object_name on every feature", failingFeatureNumbers(geojson.features, (feature) => !named(feature)), "object_name is missing");
  return result.ok ? result : { ...result, fix: "object_name" };
}

export function commonObjectName(geojson) {
  const counts = new Map();
  for (const feature of geojson.features.filter(named)) counts.set(feature.properties.object_name, (counts.get(feature.properties.object_name) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

export function withObjectName(geojson, name) {
  const features = geojson.features.map((feature) => (named(feature) ? feature : { ...feature, properties: { ...feature.properties, object_name: name.trim() } }));
  return { ...geojson, features };
}

function ringProblem(ring) {
  if (ring.length < 4) return true;
  const [first, last] = [ring[0], ring.at(-1)];
  return first[0] !== last[0] || first[1] !== last[1] || ringArea(ring) === 0;
}

function lineProblem(line) {
  return line.length < 2 || line.every(([x, y]) => x === line[0][0] && y === line[0][1]);
}

export function hasBrokenShape(geometry) {
  if (geometry.type === "Polygon") return geometry.coordinates.some(ringProblem);
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat().some(ringProblem);
  if (geometry.type === "LineString") return lineProblem(geometry.coordinates);
  return geometry.coordinates.some(lineProblem);
}

const isBroken = (feature) => isWellFormed(feature) && hasBrokenShape(feature.geometry);

export function closedShapeCheck(geojson) {
  const result = checkResult("Closed outlines and lines with a length", failingFeatureNumbers(geojson.features, isBroken), "Lacks an area or a length");
  const closable = result.bad.some((number) => !isBroken(withClosedRings({ features: [geojson.features[number - 1]] }).features[0]));
  return closable ? { ...result, fix: "close_rings" } : result;
}

const samePosition = (a, b) => a[0] === b[0] && a[1] === b[1];
const closeRing = (ring) => (ring.length >= 3 && !samePosition(ring[0], ring.at(-1)) ? [...ring, ring[0]] : ring);

export function withClosedRings(geojson) {
  const close = (feature) => {
    if (!isWellFormed(feature)) return feature;
    const { geometry } = feature;
    if (geometry.type === "Polygon") return { ...feature, geometry: { ...geometry, coordinates: geometry.coordinates.map(closeRing) } };
    if (geometry.type === "MultiPolygon") return { ...feature, geometry: { ...geometry, coordinates: geometry.coordinates.map((polygon) => polygon.map(closeRing)) } };
    return feature;
  };
  return { ...geojson, features: geojson.features.map(close) };
}

function repeatedKeys(features, keyOf) {
  const seen = new Set();
  return features.map((feature) => {
    if (!feature.geometry) return false;
    const key = keyOf(feature);
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

const shapeKey = (feature) => JSON.stringify(feature.geometry);
const featureKey = (feature) => JSON.stringify([feature.id, feature.geometry, feature.properties ?? {}]);

export function duplicateCheck(geojson) {
  const repeated = repeatedKeys(geojson.features, shapeKey);
  const result = checkResult("One feature per object, each shape once", failingFeatureNumbers(geojson.features, (_feature, index) => repeated[index]), "The same shape twice");
  return repeatedKeys(geojson.features, featureKey).some(Boolean) ? { ...result, fix: "duplicates" } : result;
}

export function withoutDuplicates(geojson) {
  const repeated = repeatedKeys(geojson.features, featureKey);
  return { ...geojson, features: geojson.features.filter((_feature, index) => !repeated[index]) };
}

export function typeKeys(geojson) {
  const keys = new Set(geojson.features.flatMap((feature) => Object.keys(feature.properties ?? {})));
  return [...keys].filter((key) => !LABEL_PROPERTIES.includes(key)).sort();
}

export function chosenTypeKey(keys, type) {
  return [type, "class"].find((key) => keys.includes(key)) ?? (keys.length === 1 ? keys[0] : null);
}

function typeLabel(feature, typeKey) {
  const value = typeKey ? feature.properties?.[typeKey] : feature.properties?.object_name;
  return value === undefined || value === null || value === "" ? NO_TYPE : String(value);
}

export function typeCounts(geojson, typeKey) {
  const counts = new Map();
  for (const feature of geojson.features) {
    const label = typeLabel(feature, typeKey);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export const isLine = (feature) => ["LineString", "MultiLineString"].includes(feature.geometry?.type);

export function holdsLines(geojson) {
  const shaped = geojson.features.filter(isWellFormed);
  return shaped.length > 0 && shaped.every(isLine);
}

export function zoomFromTileIds(geojson) {
  const tileId = geojson.features.map((feature) => feature.properties?.tile_id).find((value) => /^\d+-\d+-\d+$/.test(value ?? ""));
  return tileId ? Number(tileId.split("-")[0]) : null;
}

export function typeTable(geojson, typeKey, { lineKilometres, featureTiles }) {
  const total = geojson.features.length;
  const kilometres = new Map();
  const tiles = new Map();
  for (const feature of geojson.features.filter(isMappable)) {
    const label = typeLabel(feature, typeKey);
    if (isLine(feature)) kilometres.set(label, (kilometres.get(label) ?? 0) + lineKilometres(feature));
    if (!tiles.has(label)) tiles.set(label, new Set());
    for (const key of featureTiles(feature)) tiles.get(label).add(key);
  }
  return typeCounts(geojson, typeKey).map(([label, count]) => ({
    label,
    count,
    share: (count / total) * 100,
    kilometres: kilometres.get(label) ?? 0,
    tiles: tiles.get(label)?.size ?? 0,
  }));
}

export function topType(counts) {
  return counts.find(([name]) => name !== NO_TYPE) ?? ["", 0];
}

export function targetCheck(counts) {
  const [label, count] = topType(counts);
  const title = `At least ${TARGET_OBJECTS.toLocaleString("en")} of the most common type`;
  if (count >= TARGET_OBJECTS) return { title, ok: true, detail: `${label}: ${count.toLocaleString("en")}.` };
  return { title, ok: false, detail: label ? `The most common, ${label}, has ${count.toLocaleString("en")}.` : "Every label lacks a type value." };
}

export function topLineRow(rows) {
  return rows.filter((row) => row.label !== NO_TYPE).sort((a, b) => b.tiles - a.tiles)[0] ?? null;
}

export function lineTargetCheck(rows, zoom) {
  const title = `At least ${TARGET_OBJECTS.toLocaleString("en")} tiles of one type`;
  if (zoom === null) return { title, ok: false, detail: "Choose the project zoom to count the tiles the lines touch." };
  const top = topLineRow(rows);
  if (!top) return { title, ok: false, detail: "Every label lacks a type value." };
  const summary = `${top.label}: ${top.tiles.toLocaleString("en")} tiles at zoom ${zoom} (${top.kilometres.toFixed(1)} km).`;
  return { title, ok: top.tiles >= TARGET_OBJECTS, detail: summary };
}

export function labelledTiles(geojson, featureTiles) {
  return new Set(geojson.features.filter(isMappable).flatMap(featureTiles)).size;
}

export function spreadCheck(tiles, zoom) {
  const title = `Spread over at least ${SPREAD_TILES.toLocaleString("en")} tiles`;
  if (zoom === null) return { title, ok: false, warning: true, detail: "Choose the project zoom to count the tiles the labels touch." };
  const detail = `All labels: ${tiles.toLocaleString("en")} tiles at zoom ${zoom}.`;
  if (tiles >= SPREAD_TILES) return { title, ok: true, detail };
  if (tiles >= MINIMUM_SPREAD_TILES) return { title, ok: false, warning: true, detail: `${detail} Accepted; more tiles give the model more training images.` };
  return { title, ok: false, detail: `${detail} Below ${MINIMUM_SPREAD_TILES} tiles isn't accepted; label a larger area.` };
}

export function fileChecks(geojson) {
  const collection = collectionCheck(geojson);
  if (!collection.ok) return [collection];
  return [collection, imageryUrlCheck(geojson), lonLatCheck(geojson), shapeCheck(geojson), objectNameCheck(geojson), closedShapeCheck(geojson), duplicateCheck(geojson)];
}
