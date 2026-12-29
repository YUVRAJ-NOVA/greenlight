// Every item gets a cover made from its own title, type and id.
// Nothing is fetched from the link, and the same item always gets the same cover.

// Red and green are left out on purpose. Only the review marks use them.
const inks = [
  { paper: "#f4b41a", shape: "#151515", text: "#151515" },
  { paper: "#2743c6", shape: "#f5a3b7", text: "#ffffff" },
  { paper: "#f5a3b7", shape: "#2743c6", text: "#151515" },
  { paper: "#151515", shape: "#f4b41a", text: "#ffffff" },
  { paper: "#9ccdeb", shape: "#ffffff", text: "#151515" },
];

// Shapes stay in the right third and titles in the left part, so they never overlap.
const cutouts = [
  // low sun
  "M104 44C102 20 124 5 146 11C168 17 173 48 156 62C138 75 107 68 104 44Z",
  // leaning bars
  "M102 0L112 0L108 60L100 57ZM118 0L130 0L124 74L114 71ZM136 0L148 0L141 52L132 54ZM153 0L160 0L160 80L148 77Z",
  // steps
  "M100 0L160 0L160 78L148 76L147 58L133 59L132 39L117 40L116 19L100 20Z",
  // split arc
  "M160 4C130 3 104 24 101 60L119 62C121 40 138 25 160 26ZM160 38C145 38 134 48 132 63L160 66Z",
];

// Turns an id into a number that never changes
function seedFrom(text) {
  let seed = 7;
  for (const letter of String(text)) seed = (seed * 31 + letter.charCodeAt(0)) % 100003;
  return seed;
}

function svgBox(content) {
  return `<svg viewBox="0 0 160 90" preserveAspectRatio="none">${content}</svg>`;
}

// Looks like the optical soundtrack printed on the edge of old film
function soundtrack(seed, color) {
  let top = "M0 34";
  let bottom = "";
  for (let x = 0; x <= 160; x += 2) {
    const swell = Math.sin((x + seed) / 13) * Math.sin((x + seed) / 31);
    const detail = Math.abs(Math.sin(x * 1.7 + seed));
    const height = 2 + Math.abs(swell) * 20 * (0.35 + detail * 0.65);
    top += `L${x} ${(34 - height).toFixed(1)}`;
    bottom = `L${x} ${(34 + height).toFixed(1)}` + bottom;
  }
  return svgBox(`<path d="${top}${bottom}Z" fill="${color}"/>`);
}

function newsColumns(seed) {
  let lines = "";
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 7; row++) {
      if (column === seed % 3 && row < 5) continue; // room for the picture
      const width = row === 6 ? 24 : 41 + ((seed + row * 7 + column) % 4);
      lines += `<rect x="${9 + column * 49}" y="${57 + row * 5}" width="${width}" height="1.6" fill="#8d8d88"/>`;
    }
  }
  const picture = `<rect x="${9 + (seed % 3) * 49}" y="56" width="44" height="23" fill="${inks[seed % 3].paper}"/>`;
  return svgBox(`<rect x="9" y="8" width="142" height="1.4" fill="#151515"/>${lines}${picture}`);
}

function makeCover(item) {
  const seed = seedFrom(item.id);
  const ink = inks[seed % inks.length];
  const cover = document.createElement("div");
  cover.className = `cover ${item.content_type}`;

  if (item.content_type === "article") {
    cover.innerHTML = newsColumns(seed);
  } else {
    cover.style.background = ink.paper;
    cover.style.color = ink.text;
    cover.innerHTML = item.content_type === "audio"
      ? soundtrack(seed, ink.shape)
      : svgBox(`<path d="${cutouts[seed % cutouts.length]}" fill="${ink.shape}"/>`);
  }

  const title = document.createElement("span");
  title.textContent = item.title;
  // Smaller type for long titles, and for long words so they never break in the middle
  const longestWord = Math.max(...item.title.split(/\s+/).map((word) => word.length));
  const tightSpace = item.content_type === "video";
  if (item.title.length > 34 || (tightSpace && longestWord > 8)) title.className = "long";
  if (item.title.length > 70 || (tightSpace && longestWord > 12)) title.className = "longer";
  cover.append(title);
  return cover;
}

// The marks an editor leaves on a contact sheet.
// A circle means "use this one". The loop and underline mean "go round again".
const marks = {
  approved: ["M52 -7C104 -15 170 -6 168 42C166 92 96 101 48 96C2 91 -13 62 -7 32C-2 6 44 -9 112 -5"],
  changes_requested: [
    "M139 1C124 -6 108 4 108 21C109 41 135 47 147 33C151 28 153 22 152 15",
    "M142 23L152 13L162 25",
    "M8 92C38 84 74 86 104 88C72 88 42 91 24 97C48 93 70 93 88 95",
  ],
};

function makeMark(status) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 160 90");
  svg.setAttribute("class", `mark ${status}`);
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = (marks[status] || []).map((path) => `<path d="${path}" pathLength="1"/>`).join("");
  return svg;
}

// A cover on a piece of film, with the mark on top
function makeFrame(item) {
  const film = document.createElement("div");
  film.className = `film ${item.status}`;
  film.append(makeCover(item), makeMark(item.status));
  return film;
}
