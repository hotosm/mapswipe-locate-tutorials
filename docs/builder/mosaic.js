import { EXAMPLE_IMAGES, fetchItem, imageTitle, mosaicTileUrl, parseImageIds, rangeWarning, unionBounds } from "./mosaic-tools.js";
import { showMapLoading } from "./map-loading.js";
import { copyText, foldSetup, setStatus, working } from "./setup-card.js";

const element = (id) => document.getElementById(id);

const map = new maplibregl.Map({
  container: "map",
  style: { version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#e9ecf1" } }] },
  center: [0, 20],
  zoom: 1,
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }));
showMapLoading(map);

function replaceSource(id, source, layer) {
  if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(id)) map.removeSource(id);
  map.addSource(id, source);
  map.addLayer({ id, source: id, ...layer });
}

function addImageInput(value = "") {
  const row = document.createElement("div");
  row.className = "image-row";
  const input = document.createElement("input");
  input.type = "text";
  input.value = value;
  input.placeholder = "Browse link, TMS URL, image ID or merged tile URL";
  input.setAttribute("aria-label", "Image link, Copy TMS URL, image ID or merged tile URL");
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "secondary";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => {
    row.remove();
    updateRemoveButtons();
  });
  row.append(input, remove);
  element("image-inputs").append(row);
  updateRemoveButtons();
  return input;
}

// A mosaic needs two images, so the last two rows cannot be removed.
function updateRemoveButtons() {
  const buttons = element("image-inputs").querySelectorAll("button");
  for (const button of buttons) button.disabled = buttons.length <= 2;
}

function imageValues() {
  return [...element("image-inputs").querySelectorAll("input")].map((input) => input.value);
}

function showImageList(items) {
  element("image-list").replaceChildren(...items.map((item) => {
    const entry = document.createElement("li");
    entry.textContent = imageTitle(item);
    return entry;
  }));
}

element("setup").addEventListener("submit", (event) => {
  event.preventDefault();
  working(async () => {
    try {
      const ids = parseImageIds(imageValues());
      setStatus(`Merging ${ids.length} images...`);
      const items = await Promise.all(ids.map(fetchItem));
      const tileUrl = mosaicTileUrl(items);
      const bounds = unionBounds(items.map((item) => item.bbox));

      replaceSource("mosaic", { type: "raster", tiles: [tileUrl], tileSize: 256, maxzoom: 22, bounds }, { type: "raster" });
      const outlines = { type: "FeatureCollection", features: items.map((item) => ({ type: "Feature", geometry: item.geometry, properties: {} })) };
      replaceSource("outlines", { type: "geojson", data: outlines }, { type: "line", paint: { "line-color": "#d73f3f", "line-width": 2 } });
      map.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { padding: 20 });

      element("tile-url").textContent = tileUrl;
      showImageList(items);
      element("details").hidden = false;
      for (const id of ["copy", "open-area"]) element(id).disabled = false;
      foldSetup(`${ids.length} images merged`);
      setStatus(`Red lines are the image outlines.${rangeWarning(items)}`);
    } catch (error) {
      console.error(error);
      setStatus(error.message, true);
    }
  });
});

element("add-image").addEventListener("click", () => addImageInput().focus());

element("example").addEventListener("click", () => {
  element("image-inputs").replaceChildren();
  for (const image of EXAMPLE_IMAGES) addImageInput(image);
  element("setup").requestSubmit();
});

addImageInput();
addImageInput();

element("copy").addEventListener("click", () => copyText(element("tile-url").textContent, "Tile URL"));

element("open-area").addEventListener("click", () => {
  location.href = `area.html?image=${encodeURIComponent(element("tile-url").textContent)}`;
});
