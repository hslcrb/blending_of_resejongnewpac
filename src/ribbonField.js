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

const vertexSource = `
attribute vec2 position;
varying vec2 vUv;
void main() { vUv = position * 0.5 + 0.5; gl_Position = vec4(position, 0.0, 1.0); }
`;
const fragmentSource = `
precision highp float;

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

`;

export function mountRibbon(canvas) {
    const gl = canvas.getContext('webgl', { alpha: false, depth: false, antialias: false });
    if (!gl) return;
    const compile = (type, source) => {
        const shader = gl.createShader(type);
        if (!shader) return null;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
        gl.deleteShader(shader);
        return null;
    };
    const vertex = compile(gl.VERTEX_SHADER, vertexSource);
    const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
    const program = gl.createProgram();
    if (!vertex || !fragment || !program) {
        if (vertex) gl.deleteShader(vertex);
        if (fragment) gl.deleteShader(fragment);
        if (program) gl.deleteProgram(program);
        return;
    }
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        return;
    }
    const buffer = gl.createBuffer();
    if (!buffer) { gl.deleteProgram(program); return; }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    const size = gl.getUniformLocation(program, 'uSize');
    const angle = gl.getUniformLocation(program, 'uAngle');
    const clock = gl.getUniformLocation(program, 'uClock');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, last = null, elapsed = 0, stopped = false;
    function draw(time) {
        frame = 0;
        if (stopped || document.hidden) return;
        if (last !== null) elapsed += (time - last) / 1000;
        last = time;
        const pose = ribbonPose(motion.matches ? 0 : elapsed);
        const width = Math.max(1, canvas.clientWidth), height = Math.max(1, canvas.clientHeight);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
            gl.viewport(0, 0, width, height);
            gl.uniform2f(size, width, height);
        } else if (!canvas.dataset.ready) {
            gl.viewport(0, 0, width, height);
            gl.uniform2f(size, width, height);
        }
        gl.uniform1f(angle, pose.angle * Math.PI / 180);
        gl.uniform1f(clock, pose.clock);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        canvas.dataset.ready = 'true';
        if (!motion.matches) frame = requestAnimationFrame(draw);
    }
    function restart() {
        cancelAnimationFrame(frame);
        last = null;
        if (!stopped && !document.hidden) frame = requestAnimationFrame(draw);
    }
    function dispose() {
        stopped = true;
        cancelAnimationFrame(frame);
        delete canvas.dataset.ready;
        gl.deleteBuffer(buffer);
        gl.deleteProgram(program);
        document.removeEventListener('visibilitychange', restart);
        motion.removeEventListener('change', restart);
        window.removeEventListener('resize', restart);
        window.removeEventListener('pagehide', onHide);
        canvas.removeEventListener('webglcontextlost', dispose);
    }
    function onHide(event) { if (!event.persisted) dispose(); }
    document.addEventListener('visibilitychange', restart);
    motion.addEventListener('change', restart);
    window.addEventListener('resize', restart, { passive: true });
    window.addEventListener('pagehide', onHide);
    canvas.addEventListener('webglcontextlost', dispose, { once: true });
    restart();
}
