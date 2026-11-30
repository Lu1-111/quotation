import test from 'node:test';
import assert from 'node:assert/strict';
import { atlasHomeCamera, atlasInspectCamera, stellarWorldRadius } from '../web/src/atlas-framing.js';

// 以与屏幕无关的星域坐标检验最终投影，避免取景距离与实体渲染半径再度失配。
function project(point, eye, width, height, focal, radius) {
  const x = point.x - eye.x;
  const y = point.y - eye.y;
  const z = point.z - eye.z;
  const across = x * Math.cos(eye.yaw) - z * Math.sin(eye.yaw);
  const back = x * Math.sin(eye.yaw) + z * Math.cos(eye.yaw);
  const above = y * Math.cos(eye.pitch) + back * Math.sin(eye.pitch);
  const depth = y * Math.sin(eye.pitch) - back * Math.cos(eye.pitch);
  assert.ok(depth > 8);
  const scale = focal / depth;
  return { x: width / 2 + across * scale, y: height / 2 - above * scale, diameter: 2 * radius * scale };
}

test('全景与检视镜头使用同一恒星半径，桌面及手机均保留恒星与知识行星的尺度关系', () => {
  const star = { isMainStar: true, pos: { x: 16, y: 8, z: -3 } };
  const planet = { pos: { x: 142, y: -51, z: 38 } };
  const nodes = [star, planet, { pos: { x: -85, y: 103, z: -107 } }];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const focal = height / (2 * Math.tan(55 * Math.PI / 360));
    const shortSide = Math.min(width, height);
    const radius = stellarWorldRadius(nodes, star);
    const home = atlasHomeCamera(nodes, star, width, height, focal);
    const sun = project(star.pos, home, width, height, focal, radius);
    assert.ok(sun.diameter >= shortSide * .18 && sun.diameter <= shortSide * .22);
    assert.ok(sun.x < width / 2 && sun.x > sun.diameter / 2);
    const inspect = atlasInspectCamera(star, home, width, height, focal, radius);
    const close = project(star.pos, inspect, width, height, focal, radius);
    assert.ok(close.diameter >= shortSide * .65 && close.diameter <= shortSide * .85);
    const planetRadius = radius * .06;
    const visiting = atlasInspectCamera(planet, inspect, width, height, focal, planetRadius);
    const body = project(planet.pos, visiting, width, height, focal, planetRadius);
    assert.ok(Math.abs(body.diameter / shortSide - .22) < .01);
  }
});
