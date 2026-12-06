// =====================================================================
// geometry.js : 메시 생성과 GPU 버퍼 관리
//  모든 메시는 "단위 크기"로 한 번만 만들어 GPU에 올리고,
//  천체마다 모델-뷰 행렬(크기·위치·회전)만 바꿔서 다시 그린다 (인스턴스화 변환).
//
//  메시 종류
//   - 구     : 단위 구 (반지름 1)                        → TRIANGLES + 인덱스
//   - 고리   : xz 평면의 납작한 원판 띠 (행성 반지름 = 1 기준) → TRIANGLE_STRIP
//   - 궤도선 : xz 평면의 단위 원                          → LINE_LOOP
//   - 자전축 : y축 선분                                    → LINES
// =====================================================================

// 공통: 배열을 GPU 버퍼로
function createArrayBuffer(gl, data)
{
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, flatten(data), gl.STATIC_DRAW);
    return buf;
}

// ---------------------------------------------------------------------
// 단위 구 (위도-경도 분할)
//  θ : 0 ~ π (북극 → 남극),  φ : 0 ~ 2π (y축을 도는 방위각)
// ---------------------------------------------------------------------
//  텍스처 좌표 (s, t) : 구 맵 — 매개변수형 구의 (경도, 위도)를 그대로 텍스처 공간에 대응
//    t = 1 − lat/latBands : 북극(lat=0) → t=1(이미지 위), 남극 → t=0
//        (configureTexture에서 UNPACK_FLIP_Y로 이미지를 뒤집으므로 t=1이 이미지 맨 위)
//    s = 1 − lon/lonBands : 경도 방향. 이 메시는 φ가 커질수록 "서쪽"으로 가므로(+y에서 보면 시계 방향)
//        1에서 빼 주어야 등장방형 지도의 동쪽(s 증가)과 자전 방향(동쪽)이 맞고 지도가 좌우로 뒤집히지 않는다
//    경도 끝(lon = lonBands)의 정점을 시작(lon = 0)과 따로 두었기 때문에
//    이음새에서 s = 0과 s = 1이 각자 다른 정점에 들어가 텍스처가 한 바퀴 다 감긴다.
//    (같은 정점을 공유하면 마지막 띠에서 s가 1 → 0으로 거꾸로 보간되어 지도 전체가 압축된 줄이 생김)
function createSphere(latBands, lonBands)
{
    var positions = [];
    var normals   = [];
    var texCoords = [];
    var indices   = [];

    for (var lat = 0; lat <= latBands; lat++) {
        var theta = lat * Math.PI / latBands;
        var sinT = Math.sin(theta);
        var cosT = Math.cos(theta);

        for (var lon = 0; lon <= lonBands; lon++) {
            var phi = lon * 2.0 * Math.PI / lonBands;
            var x = sinT * Math.cos(phi);
            var y = cosT;
            var z = sinT * Math.sin(phi);

            positions.push(vec4(x, y, z, 1.0));   // 점 → w = 1
            normals.push(vec3(x, y, z));          // 단위 구: 중심 → 정점 방향 = 법선
            texCoords.push(vec2(1.0 - lon / lonBands, 1.0 - lat / latBands));   // (s, t)
        }
    }

    // 격자 한 칸 = 삼각형 2개
    //     a ---- a+1
    //     |    / |
    //     b ---- b+1
    for (var lat = 0; lat < latBands; lat++) {
        for (var lon = 0; lon < lonBands; lon++) {
            var a = lat * (lonBands + 1) + lon;
            var b = a + lonBands + 1;
            indices.push(a, a + 1, b);
            indices.push(b, a + 1, b + 1);
        }
    }
    return { positions: positions, normals: normals, texCoords: texCoords, indices: indices };
}

function initSphereBuffers(gl, latBands, lonBands)
{
    var mesh = createSphere(latBands, lonBands);
    if (mesh.positions.length > 65535) alert("구 분할 수가 너무 큽니다 (정점 수 > 65535)");

    var iBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, iBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(mesh.indices), gl.STATIC_DRAW);

    return {
        vBuffer: createArrayBuffer(gl, mesh.positions),
        nBuffer: createArrayBuffer(gl, mesh.normals),
        tBuffer: createArrayBuffer(gl, mesh.texCoords),   // 텍스처 좌표 (vec2)
        iBuffer: iBuffer,
        count:   mesh.indices.length,
        mode:    gl.TRIANGLES,
        indexed: true
    };
}

// ---------------------------------------------------------------------
// 고리 (xz 평면의 원판 띠)
//  innerR, outerR : 행성 반지름을 1로 했을 때의 안쪽·바깥쪽 반지름
//  TRIANGLE_STRIP : 정점을 바깥0, 안쪽0, 바깥1, 안쪽1, … 순서로 넣으면
//                   연속한 3개씩 삼각형이 되어 띠가 이어진다. (정점 2(N+1)개로 삼각형 2N개)
//  법선은 모두 +y (평면). 뒷면은 셰이더의 uTwoSided로 뒤집어서 조명한다.
// ---------------------------------------------------------------------
function initRingBuffers(gl, innerR, outerR, segments)
{
    var positions = [];
    var normals   = [];
    for (var i = 0; i <= segments; i++) {           // 마지막 = 처음 위치 → 띠가 닫힘
        var a = 2.0 * Math.PI * i / segments;
        var c = Math.cos(a), s = -Math.sin(a);
        positions.push(vec4(outerR * c, 0.0, outerR * s, 1.0));
        positions.push(vec4(innerR * c, 0.0, innerR * s, 1.0));
        normals.push(vec3(0, 1, 0));
        normals.push(vec3(0, 1, 0));
    }
    return {
        vBuffer: createArrayBuffer(gl, positions),
        nBuffer: createArrayBuffer(gl, normals),
        count:   positions.length,
        mode:    gl.TRIANGLE_STRIP,
        indexed: false
    };
}

// ---------------------------------------------------------------------
// 궤도선 : xz 평면의 단위 원 (LINE_LOOP : 마지막 점과 첫 점을 자동으로 이음)
//  실제 비율에서 해왕성 궤도 반지름은 4498 단위인데 행성 반지름은 0.025 단위다.
//  분할이 적으면 원 대신 다각형이 되어 행성이 선에서 벗어나 보이므로 많이 나눈다.
//  현과 호의 최대 차이 = R·(1 − cos(π/N)) → N=4096, R=4498 이면 약 0.0013
// ---------------------------------------------------------------------
function initCircleBuffer(gl, segments)
{
    var positions = [];
    for (var i = 0; i < segments; i++) {
        var a = 2.0 * Math.PI * i / segments;
        // rotate(θ, y)가 (1,0,0)을 (cosθ, 0, −sinθ)로 보내므로 같은 방향으로 맞춘다
        positions.push(vec4(Math.cos(a), 0.0, -Math.sin(a), 1.0));
    }
    return { vBuffer: createArrayBuffer(gl, positions), nBuffer: null,
             count: positions.length, mode: gl.LINE_LOOP, indexed: false };
}

// 자전축 : y축 방향 선분 (행성 반지름 = 1 기준으로 위아래 1.6배까지)
function initAxisBuffer(gl)
{
    var positions = [ vec4(0.0, -1.6, 0.0, 1.0), vec4(0.0, 1.6, 0.0, 1.0) ];
    return { vBuffer: createArrayBuffer(gl, positions), nBuffer: null,
             count: 2, mode: gl.LINES, indexed: false };
}

// ---------------------------------------------------------------------
// 메시를 attribute에 연결
//  posLoc  : 위치 attribute 위치 (셰이더 프로그램마다 다를 수 있어 인자로 받음)
//  normLoc : 법선 attribute 위치 (picking 셰이더처럼 없으면 -1)
//  texLoc  : 텍스처 좌표 attribute 위치 (없으면 -1 또는 생략)
//  메시에 법선·텍스처 좌표가 없으면(선, 고리) 그 배열을 끄고 상수 값을 넣는다.
//  → 켜 둔 채로 두면 이전 메시(구)의 버퍼를 계속 읽어 정점 수가 안 맞는 오류가 날 수 있다.
// ---------------------------------------------------------------------
function bindMesh(gl, mesh, posLoc, normLoc, texLoc)
{
    if (texLoc !== undefined && texLoc >= 0) {
        if (mesh.tBuffer) {
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.tBuffer);
            gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, 0, 0);   // vec2 (s, t)
            gl.enableVertexAttribArray(texLoc);
        } else {
            gl.disableVertexAttribArray(texLoc);
            gl.vertexAttrib2f(texLoc, 0.0, 0.0);
        }
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vBuffer);
    gl.vertexAttribPointer(posLoc, 4, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(posLoc);

    if (normLoc >= 0) {
        if (mesh.nBuffer) {
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.nBuffer);
            gl.vertexAttribPointer(normLoc, 3, gl.FLOAT, false, 0, 0);
            gl.enableVertexAttribArray(normLoc);
        } else {
            gl.disableVertexAttribArray(normLoc);
            gl.vertexAttrib3f(normLoc, 0.0, 1.0, 0.0);
        }
    }

    if (mesh.indexed) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.iBuffer);
}

// 현재 uniform(모델-뷰 행렬 등)으로 메시를 그린다
function drawMesh(gl, mesh)
{
    if (mesh.indexed) gl.drawElements(mesh.mode, mesh.count, gl.UNSIGNED_SHORT, 0);
    else              gl.drawArrays(mesh.mode, 0, mesh.count);
}
