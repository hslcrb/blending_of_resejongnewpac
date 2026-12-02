import * as THREE from 'three';

export const RIBBON = Object.freeze({
    angle: 135, motionAmount: 0.14, wave: 12, waveClock: 20.75,
    grain: 0.16, vignette: 0.208,
    palette: ['#AFF33E', '#FFFFFF', '#94E59C', '#9FE694', '#FFFFFF', '#A3E635', '#FFFFFF'],
    // Feathered boundaries of the reference preset when the bands are flat.
    edges: [[0.125, 0.1328], [0.2722, 0.2878], [0.3972, 0.4297],
        [0.6003, 0.6263], [0.7537, 0.7563], [0.8787, 0.88]],
});

export function ribbonPose(seconds) {
    return {
        angle: RIBBON.angle + Math.sin(seconds * 0.6) * 28 * RIBBON.motionAmount,
        clock: RIBBON.waveClock + seconds * 1.2,
    };
}

const rgb = (hex) => 'vec3(' + hex.slice(1).match(/../g).map((x) => (Number.parseInt(x, 16) / 255).toFixed(8)).join(',') + ')';
const transitions = RIBBON.edges.map(([a, b], i) =>
    `color = mix(color, ${rgb(RIBBON.palette[i + 1])}, smoothstep(${a}, ${b}, stripe));`
).join('\n');

export function createRibbonField() {
    const scene = new THREE.Scene();
    const camera = new THREE.Camera();
    const geometry = new THREE.PlaneGeometry(2, 2);
    const uniforms = {
        uSize: { value: new THREE.Vector2(1, 1) },
        uAngle: { value: THREE.MathUtils.degToRad(RIBBON.angle) },
        uClock: { value: RIBBON.waveClock },
    };
    const material = new THREE.ShaderMaterial({
        uniforms, depthTest: false, depthWrite: false, toneMapped: false,
        vertexShader: `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = vec4(position.xy, 0.0, 1.0);
            }
        `,
        fragmentShader: `
            uniform vec2 uSize;
            uniform float uAngle;
            uniform float uClock;
            varying vec2 vUv;

            float noiseAt(vec2 cell) {
                vec3 p = fract(vec3(cell.xyx) * 0.1031 + 0.017);
                p += dot(p, p.yzx + 33.33);
                return fract((p.x + p.y) * p.z);
            }

            void main() {
                vec2 point = (vUv - 0.5) * uSize;
                vec2 axis = vec2(sin(uAngle), cos(uAngle));
                vec2 across = vec2(-axis.y, axis.x);
                float crossAxis = dot(point, across) / dot(uSize, abs(across)) + 0.5;
                float stripe = dot(point, axis) / dot(uSize, abs(axis)) + 0.5;
                stripe += ${(RIBBON.wave / 100 * 0.35).toFixed(8)}
                    * sin(crossAxis * 2.4 * 6.28318530718 + uClock);
                vec3 color = ${rgb(RIBBON.palette[0])};
                ${transitions}
                float radius = length(point) / (0.5 * length(uSize));
                color *= 1.0 - ${RIBBON.vignette} * smoothstep(0.52, 1.0, radius);
                vec2 px = vUv * uSize;
                float grain = noiseAt(floor(px)) * 0.7 + noiseAt(floor(px * 0.49)) * 0.3;
                vec3 overlay = mix(2.0 * color * grain,
                    1.0 - 2.0 * (1.0 - color) * (1.0 - grain), step(0.5, color));
                gl_FragColor = vec4(mix(color, overlay, ${RIBBON.grain}), 1.0);
            }
        `,
    });
    const quad = new THREE.Mesh(geometry, material);
    quad.frustumCulled = false;
    scene.add(quad);

    return {
        resize(width, height) { uniforms.uSize.value.set(width, height); },
        render(renderer, seconds) {
            const { angle, clock } = ribbonPose(seconds);
            uniforms.uAngle.value = THREE.MathUtils.degToRad(angle);
            uniforms.uClock.value = clock;
            renderer.render(scene, camera);
        },
        dispose() { geometry.dispose(); material.dispose(); },
    };
}
