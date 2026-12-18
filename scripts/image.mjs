// Builds this repo's images and pushes them to the image registry (locally a container on port 5001).
import { spawnSync } from 'node:child_process';

const registry = process.env.IMAGE_REGISTRY ?? 'localhost:5001';
const tag = process.env.IMAGE_TAG ?? 'dev';
const images = [
  { name: 'graph', file: 'Dockerfile' },
  { name: 'router', file: 'Dockerfile.router' },
];
for (const { name, file } of images) {
  const ref = `${registry}/garage/${name}:${tag}`;
  for (const args of [['build', '-f', file, '-t', ref, '.'], ['push', ref]]) {
    const r = spawnSync('docker', args, { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
  console.log(`✓ ${ref}`);
}
