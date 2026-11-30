import { IMAGE_HINT, matchImageId, orderedBounds, parseImageId, RASTER_API, renderQuery } from "./area-tools.js";

const MERGER_HINT = "Paste an imagery.hotosm.org link, a Copy TMS URL, an image ID or a merged tile URL.";
const STAC_ITEMS = "https://api.imagery.hotosm.org/stac/collections/openaerialmap/items";
export const EXAMPLE_IMAGES = [
  "https://imagery.hotosm.org/browse?lat=27.6337&lon=85.5228&zoom=13.4&selected_id=62d86c65d8499800053796c4",
  "https://imagery.hotosm.org/browse?lat=27.6190&lon=85.5425&zoom=17&selected_id=64fac6d25ee57100013326fb",
];

export function parseImageIds(values) {
  const ids = values.map((value, index) => ({ value: value.trim(), position: index + 1 })).filter(({ value }) => value).flatMap(({ value, position }) => linkedValues(value).map((part) => {
    const id = matchImageId(part);
    if (!id) throw new Error(`Image ${position}: ${MERGER_HINT}`);
    return id;
  }));
  const unique = [...new Set(ids)];
  if (unique.length < 2) throw new Error("Add at least two different images.");
  return unique;
}

export function mosaicTileUrl(items) {
  return `${RASTER_API}/collections/openaerialmap/tiles/WebMercatorQuad/{z}/{x}/{y}?ids=${items.map((item) => item.id).join(",")}&exitwhenfull=false&skipcovered=false&${renderQuery({ rescale: sharedRescale(items) })}`;
}

export function rangeWarning(items) {
  const unranged = items.filter((item) => !item.properties?.renders?.browse?.rescale);
  if (unranged.length === 0 || unranged.length === items.length) return "";
  return ` Images without a stored colour range may look black next to the others: ${unranged.map(imageTitle).join(", ")}. Leave them out of the merged tile URL.`;
}

function sharedRescale(items) {
  const ranges = items.map((item) => item.properties?.renders?.browse?.rescale).filter(Boolean);
  if (ranges.length === 0) return undefined;
  const bands = 3;
  return Array.from({ length: bands }, (_, band) => {
    const bandRanges = ranges.map((range) => (range.length === bands ? range[band] : range[0]));
    return [Math.min(...bandRanges.map(([min]) => min)), Math.max(...bandRanges.map(([, max]) => max))];
  });
}

export function parseImageIdsFromLink(text, hint = IMAGE_HINT) {
  return [...new Set(linkedValues(text).map((value) => parseImageId(value, hint)))];
}

function linkedValues(text) {
  const listed = text.match(/[?&]ids=([^&]+)/);
  if (!listed) return [text];
  try {
    return decodeURIComponent(listed[1]).split(",");
  } catch (error) {
    if (error instanceof URIError) return [listed[1]];
    throw error;
  }
}

export async function fetchItem(id) {
  const response = await fetch(`${STAC_ITEMS}/${id}`);
  if (!response.ok) throw new Error(`Image ${id} was not found (HTTP ${response.status}).`);
  return response.json();
}

export function imageTitle(item) {
  const date = item.properties?.datetime ?? item.properties?.start_datetime;
  return `${item.properties?.title ?? item.id} (${date?.slice(0, 10) ?? "no date"})`;
}

export function unionBounds(items) {
  const bboxes = items.map(orderedBounds);
  return [
    Math.min(...bboxes.map((bbox) => bbox[0])),
    Math.min(...bboxes.map((bbox) => bbox[1])),
    Math.max(...bboxes.map((bbox) => bbox[2])),
    Math.max(...bboxes.map((bbox) => bbox[3])),
  ];
}
