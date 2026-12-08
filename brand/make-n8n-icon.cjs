// T4056 (2026-12-08): writes the n8n node and credential icons from brand/fox-head.svg, the family fox head that T761
// traced from brand/fox-head-square-512.png (the same vector serves foxapis.com, mentionfox.com and getfoxchat.com).
//
// Nothing is drawn here. The script reads the vector's own polygons and gradients and writes them out flat: the
// mirrored half is written as its mirror image and the two chin holes become even-odd cut-outs of the outline, so the
// icon has no <use>, no xlink, no mask and no embedded picture (n8n's catalogue pipelines and sanitisers handle plain
// shapes; a wrapped PNG was what showed as a broken or blurry logo). Renders match the vector pixel for pixel.
//
// Run: node brand/make-n8n-icon.cjs   (then npm run build copies the icons into dist/)
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(__dirname, "fox-head.svg");
const OUT = [
	"nodes/FoxApis/icons/foxapis.svg",
	"nodes/FoxApisCompany/icons/foxapis.svg",
	"credentials/foxapis.svg",
];

const src = fs.readFileSync(SRC, "utf8");
const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];
const polys = (block) => [...block.matchAll(/<polygon\b[^>]*\/>/g)].map((m) => ({ fill: attr(m[0], "fill"), points: attr(m[0], "points") }));
const pts = (s) => s.trim().split(/\s+/).map((p) => p.split(",").map(Number));
const mirror = (s) => pts(s).map(([x, y]) => `${512 - x},${y}`).reverse().join(" ");
const sub = (s) => "M" + pts(s).map(([x, y]) => `${x},${y}`).join(" L") + " Z";
const side = (s) => (pts(s).every(([x]) => x < 256) ? "left" : pts(s).every(([x]) => x > 256) ? "right" : "both");

const gradients = [...src.matchAll(/<(radialGradient|linearGradient)\b[\s\S]*?<\/\1>/g)].map((m) => m[0].replace(/\s*\n\s*/g, ""));
const half = polys((src.match(/<g id="half">([\s\S]*?)<\/g>/) || [])[1] || "");
const holes = polys((src.match(/<mask\b[\s\S]*?<\/mask>/) || [""])[0]).filter((p) => p.fill === "#000");
const front = polys((src.match(/<\/defs>([\s\S]*)<\/svg>/) || [])[1] || "");
if (gradients.length !== 2 || half.length !== 3 || holes.length !== 2 || front.length !== 4) {
	throw new Error(`brand/fox-head.svg no longer has the expected shape (gradients ${gradients.length}, half ${half.length}, holes ${holes.length}, front ${front.length}): check it before writing icons`);
}

const [outline, ...inner] = half;
const holeOn = (where) => holes.filter((h) => side(h.points) === where).map((h) => sub(h.points)).join(" ");
const body = [
	`<path fill="${outline.fill}" fill-rule="evenodd" d="${sub(outline.points)} ${holeOn("left")}"/>`,
	`<path fill="${outline.fill}" fill-rule="evenodd" d="${sub(mirror(outline.points))} ${holeOn("right")}"/>`,
	...inner.flatMap((p) => [`<polygon fill="${p.fill}" points="${p.points}"/>`, `<polygon fill="${p.fill}" points="${mirror(p.points)}"/>`]),
	...front.map((p) => `<polygon fill="${p.fill}" points="${p.points}"/>`),
];
const svg = [
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">',
	"<!-- The family fox head, written flat from brand/fox-head.svg by brand/make-n8n-icon.cjs. Never redraw. -->",
	`<defs>${gradients.join("")}</defs>`,
	...body,
	"</svg>",
	"",
].join("\n");

for (const rel of OUT) fs.writeFileSync(path.join(ROOT, rel), svg);
console.log(`wrote ${OUT.length} icons, ${svg.length} bytes each`);
