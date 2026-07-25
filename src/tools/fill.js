import { pointsAlongLine } from "../utils.js"

let isDrawing = false;
function getPixel(pixelData, x, y) {
  if (x < 0 || y < 0 || x >= pixelData.width || y >= pixelData.height) {
    return -1;  // impossible color
  } else {
    return pixelData.data[y * pixelData.width + x];
  }
}
function hexToRGB(h) {
  let r = 0, g = 0, b = 0;

  r = h[1] + h[2];
  g = h[3] + h[4];
  b = h[5] + h[6];
  let hex = "0xff" + b + g + r
  return parseInt(hex, 16);
}

// how far around a pixel has to be clear for the fill to keep spreading through it.
// 1 => a seam has to be at least 3px across to leak, but the fill still paints
// right up against the outline, it just won't squeeze past it
const GAP_RADIUS = 1;

// `painted` marks what this fill has already covered. we can't just compare
// against fillColor, since the outline is often drawn in the colour being filled
function isPassable(pixelData, painted, x, y, targetColor) {
  for (let dx = -GAP_RADIUS; dx <= GAP_RADIUS; dx++) {
    for (let dy = -GAP_RADIUS; dy <= GAP_RADIUS; dy++) {
      let nx = x + dx;
      let ny = y + dy;
      // the edge of the canvas isn't a wall
      if (nx < 0 || ny < 0 || nx >= pixelData.width || ny >= pixelData.height) continue;
      let i = ny * pixelData.width + nx;
      if (painted[i]) continue;
      if (pixelData.data[i] !== targetColor) return false;
    }
  }
  return true;
}

// Paint comes out in order of how far it actually had to travel to get there,
// rather than how far it is from the cursor as the crow flies, so it flows
// around a wall instead of appearing behind it. Distance is accumulated a step
// at a time and each step costs what it really measures, so the leading edge
// stays round. Counting only up/down/left/right steps would spread as a diamond
// and adding diagonals alone as an octagon, so the fill also steps like a knight
// where it can, which rounds the edge off to within half a percent of a circle.
//
// Pixels wait in buckets half a pixel of distance apart, and the nearest bucket
// is always drained first. A step never costs less than 1, so nothing is ever
// handed a shorter route after its bucket has gone by, and nothing needs sorting.
const BUCKET_SCALE = 2;
const DIAGONAL = Math.SQRT2;
const LEAP = Math.sqrt(5);

// dx, dy, what it costs, and the pixels passed over on the way. a step is only
// taken if those are clear, so the fill can't vault over a one pixel wall
const STEPS = [
  [1, 0, 1, []], [-1, 0, 1, []], [0, 1, 1, []], [0, -1, 1, []],

  [1, 1, DIAGONAL, []], [1, -1, DIAGONAL, []],
  [-1, 1, DIAGONAL, []], [-1, -1, DIAGONAL, []],

  [2, 1, LEAP, [[1, 0], [1, 1]]],
  [2, -1, LEAP, [[1, 0], [1, -1]]],
  [-2, 1, LEAP, [[-1, 0], [-1, 1]]],
  [-2, -1, LEAP, [[-1, 0], [-1, -1]]],
  [1, 2, LEAP, [[0, 1], [1, 1]]],
  [-1, 2, LEAP, [[0, 1], [-1, 1]]],
  [1, -2, LEAP, [[0, -1], [1, -1]]],
  [-1, -2, LEAP, [[0, -1], [-1, -1]]],
];

let buckets = [];
let bucketHead = 0;
let queued = 0;
let activeTarget = null;

// how far the paint walked to reach each pixel, and what it has covered so far
let walkedTo = null;
let painted = null;

function clearQueue() {
  buckets = [];
  bucketHead = 0;
  queued = 0;
  activeTarget = null;
}

// queue entries are packed into one number, since there can be millions of them
function enqueue(width, x, y, hop, dist) {
  let j = y * width + x;
  if (!hop) {
    // the distance is kept per pixel rather than read back off the bucket it
    // landed in, otherwise every step would round to the bucket size and a
    // diagonal would cost 1.5 instead of 1.41, squaring the fill off
    if (dist >= walkedTo[j]) return;
    walkedTo[j] = dist;
  }
  // never behind the front, so the queue only ever moves forward
  let i = Math.max(bucketHead, Math.round(dist * BUCKET_SCALE));
  if (!buckets[i]) buckets[i] = [];
  buckets[i].push((j << 1) | hop);
  queued++;
}

function dequeue() {
  while (queued > 0) {
    let bucket = buckets[bucketHead];
    if (bucket && bucket.length) {
      queued--;
      return bucket.pop();
    }
    buckets[bucketHead] = null;  // spent, let it go
    bucketHead++;
  }
  return -1;
}

let fillX = null;
let fillY = null;

function wait(delay = 0) {
  return new Promise((resolve) => {
    setTimeout(resolve, delay);
  });
}


class Fill {
  constructor(ctx, ctx2) {
    this.name = 'fill';
    this.ctx = ctx;
    this.ctx2 = ctx2;
    this.startTime = Date.now();
    
  }
  async  startFill(ctx, x, y, fillColor) {
  fillColor = hexToRGB(fillColor);
  x = Math.round(x)
  y = Math.round(y)
  fillX = x;
  fillY = y;
  // read the pixels in the canvas
  let imageData = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);

  // make a Uint32Array view on the pixels so we can manipulate pixels
  // one 32bit value at a time instead of as 4 bytes per pixel
  let pixelData = {
    width: imageData.width,
    height: imageData.height,
    data: new Uint32Array(imageData.data.buffer),
  };

  // get the color we're filling
  let targetColor = getPixel(pixelData, x, y);

  // check we are actually filling a different color
  if (targetColor === fillColor) {
    return
  }
  // if(targetColor === -1) {)
  // a fill already under way keeps its own front, so seeds from a drag join it
  // there. if the drag lands on a different colour the front is thrown out and
  // started again, and the loop already running is what picks the new one up
  let running = queued > 0;
  let restart = running && activeTarget !== targetColor;
  if (restart) clearQueue();

  if (!running || restart) {
    activeTarget = targetColor;
    walkedTo = new Float32Array(pixelData.width * pixelData.height).fill(Infinity);
    painted = new Uint8Array(pixelData.width * pixelData.height);
  }
  enqueue(pixelData.width, x, y, 0, bucketHead / BUCKET_SCALE);

  if (running) {
    return
  }

  let tickCount = 0;
  while (queued > 0) {

    const entry = dequeue();
    if (entry < 0) break;
    const hop = entry & 1;
    const i = entry >> 1;
    const width = pixelData.width;
    const x = i % width;
    const y = (i - x) / width;
    // squeezed pixels aren't given a distance of their own, so fall back to
    // wherever the front has got to
    const walked = hop ? bucketHead / BUCKET_SCALE : walkedTo[i];

    const currentColor = pixelData.data[i];
    if (currentColor === activeTarget) {
      pixelData.data[i] = fillColor;
      painted[i] = 1;

      // put the data back
      ++tickCount;
    let elapsed =( Date.now() - this.startTime)/1000;
      
      // 0.7 => fewer pixels per frame, so the flood fill crawls 30% slower
      const ticksPerUpdate = Math.max(1, Math.floor(0.7 * (3 + Math.min(elapsed * 20, 100) + Math.min(walked, 300))));
      // console.log(ticksPerUpdate)
      if (tickCount % ticksPerUpdate === 0) {
        ctx.putImageData(imageData, 0, 0);
        await wait(1);
      }

      if (!isDrawing) return;

      // a pixel in a tight spot gets painted and hands the fill on one last time,
      // then the spread stops. so paint reaches into corners and right up against
      // an outline, but can't keep running once it's squeezed through a small gap
      if (hop) continue;

      let seed = x === fillX && y === fillY;
      let clear = seed || isPassable(pixelData, painted, x, y, activeTarget);

      for (const [dx, dy, cost, over] of STEPS) {
        // a squeezed pixel only passes the fill straight on, never around a
        // corner, otherwise it would seep across every diagonal pen stroke
        if (!clear && (dx !== 0 && dy !== 0)) continue;

        let nx = x + dx;
        let ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= pixelData.height) continue;

        // longer steps have to be able to see over what they step across
        let blocked = false;
        for (const [ox, oy] of over) {
          let j = (y + oy) * width + (x + ox);
          if (pixelData.data[j] !== activeTarget && !painted[j]) blocked = true;
        }
        if (blocked) continue;

        enqueue(width, nx, ny, clear ? 0 : 1, walked + cost);
      }
    }
  }
  ctx.putImageData(imageData, 0, 0);

}

  select() {

  }
  drawStart({ x, y, lastX, lastY, activeColor }) {
    let { ctx } = this;
    isDrawing = true;
    this.startTime = Date.now();
    
    this.startFill(ctx, Math.round(x), Math.round(y), activeColor);


  }
  drawMove({ x, y, lastX, lastY, activeColor }) {
    let { ctx } = this;

    let points = pointsAlongLine(x, y, lastX, lastY, .5);


    points.forEach((point) => {
      this.startFill(ctx, Math.round(point.x), Math.round(point.y), activeColor);
    });

  }
  drawEnd() {
    isDrawing = false;

    clearQueue();
    this.startTime = null;

  }
  tick() {

  }

}

export default Fill