// =====================================================================
// solar.js : 초기화, 렌더 루프, 씬 그래프 순회
//  - 씬 그래프 + 행렬 스택으로 공전·자전·축 기울기
//  - 태양 위치의 점 광원 + 단편별 Blinn-Phong, 태양 발광
//  - 궤도선, 토성 고리, 자전축 표시, picking 패스(같은 순회를 다른 셰이더로)
//  - 직교 투영 대응(셰이더 E 벡터, 픽셀 크기 계산)
//  - 행성 텍스처(구 맵, 밉맵) — loadTextures / configureTexture / useBodyTexture
//
//  성능 메모
//   - GPU 버퍼·텍스처·프레임버퍼는 init()과 창 크기 변경 때만 만든다. 매 프레임 생성하는 곳 없음.
//   - 한 프레임 JS 시간 ≈ 1.5 ms (60 FPS 기준 예산 16.7 ms의 약 9%). 그리기 호출은 프레임당 약 20회.
//   - picking 패스는 클릭할 때만 그린다 (매 프레임 X).
// =====================================================================

var gl;
var canvas;
var program;             // 일반 렌더링 (Blinn-Phong)
var pickProgram;         // picking (고유 색만 출력)

// 메시 (모두 한 번만 생성해서 공유)
var sphereMesh, ringMesh, circleMesh, axisMesh;

// 일반 프로그램의 attribute / uniform 위치
var posLoc, normLoc;
var modelViewMatrixLoc, projectionMatrixLoc, normalMatrixLoc, lightPositionLoc;
var colorLoc, kaLoc, kdLoc, ksLoc, shininessLoc, unlitLoc, twoSidedLoc, orthoLoc;
var patternLoc, color2Loc, color3Loc;
var ringLoc, ringStrengthLoc;
var texCoordLoc, useTextureLoc;          // 텍스처 좌표 attribute, 텍스처 사용 여부 uniform

// data.js의 pattern.type 문자열 → 셰이더 uPattern 정수
//  (GLSL ES 1.0에는 문자열이 없으므로 번호로 넘기고, 단편 셰이더에서 if로 나눈다)
var PATTERN_IDS = { none: 0, earth: 1, mars: 2, bands: 3, jupiter: 4, blotch: 5 };

// picking 프로그램의 위치
var pickPosLoc, pickMVLoc, pickPLoc, pickColorLoc;

// ---- 행렬 스택 ----
//  modelView : "현재 좌표계"를 나타내는 행렬. 씬 그래프를 내려갈수록 오른쪽에 곱해진다.
//  mvStack   : 부모 좌표계를 잠시 저장해 두는 JS 배열 (push로 저장, pop으로 복원)
var modelView;
var mvStack = [];

// ---- 시간 (단위: 일. 프레임 수가 아니라 실제 경과 시간으로 누적) ----
//  simDays += (프레임 간 실제 경과 초) × DAYS_PER_SECOND(4) × speedMultiplier
//  → 60 FPS든 20 FPS든 1초 뒤에는 똑같이 4일이 흐른다 (컴퓨터 성능과 무관)
var lastTime        = 0;     // 직전 프레임 시각 (ms)
var simDays         = 0;     // 누적된 시뮬레이션 시간 (일). 역재생이면 줄어든다
var speedMultiplier = 1.0;   // 속도 배율 (-10 ~ 10, 슬라이더)
var paused          = false; // 일시정지 (배율과 따로 두어 재생하면 원래 배율로 돌아감)

// ---- 표시 상태 ----
var selectedBody = null; // 선택한 천체 (정보 패널, 추적, 자전축 표시)
var showOrbits   = true;
var showMinSize  = true; // 최소 표시 크기 (토글). false면 순수 실제 비율
var showAxes     = true; // 자전축 표시 (체크박스)

// 화면 표시용 최소 반지름 (픽셀)
//  실제 크기가 이보다 작게 보이면 이 크기의 점으로 키워 그린다 (조명 없이 행성 색)
//  실제 크기가 더 크면(가까이 다가가면) 원래 크기·조명 그대로 → 확대하면 자연스럽게 실제 비율로 바뀜
var DISPLAY_MIN_PIXELS = 3;

var bodiesById = [ null ];   // picking ID → 천체 (ID 0은 배경이라 비워 둠)

// picking에서 천체를 최소 몇 픽셀 반지름으로 그릴지
//  실제 비율에서는 행성이 1픽셀보다 작아 클릭할 수 없으므로, picking 패스에서만 키운다.
var PICK_MIN_PIXELS = 8;

// 디버그 : true면 광원을 V로 변환하지 않는 흔한 실수를 재현 (콘솔에서 바꿔 비교)
var lightBugDemo = false;

// 매 프레임 같은 값을 다시 만들지 않도록 상수로
var Y_AXIS = vec3(0, 1, 0);
var Z_AXIS = vec3(0, 0, 1);
var ORBIT_COLOR          = vec3(0.22, 0.28, 0.42);
var ORBIT_SELECTED_COLOR = vec3(0.9, 0.8, 0.3);
var AXIS_COLOR           = vec3(1.0, 0.35, 0.3);
var LIGHT_WORLD          = vec4(0.0, 0.0, 0.0, 1.0);   // 태양 = 월드 원점의 점 광원 (w=1)

// MV.js 구버전 호환 : 스케일 "행렬" (구버전 scalem, 신버전 scale)
function scaleMat(x, y, z)
{
    if (typeof scalem === "function") return scalem(x, y, z);
    return scale(x, y, z);
}

// 4×4 행렬 × vec4 (구버전 MV.js의 mult(행렬, 벡터)는 원소끼리 곱이라 직접 구현)
function multMatVec4(m, v)
{
    var out = [];
    for (var i = 0; i < 4; i++) {
        out.push(m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2] + m[i][3] * v[3]);
    }
    return vec4(out[0], out[1], out[2], out[3]);
}

window.onload = function init()
{
    canvas = document.getElementById("gl-canvas");

    gl = WebGLUtils.setupWebGL(canvas);
    if (!gl) { alert("WebGL을 사용할 수 없습니다"); return; }

    gl.enable(gl.DEPTH_TEST);            // z-buffer
    gl.clearColor(0.0, 0.0, 0.0, 1.0);   // 우주 배경 = 검정

    // ---- 셰이더 프로그램 2개 ----
    program     = initShaders(gl, "vertex-shader", "fragment-shader");
    pickProgram = initShaders(gl, "pick-vertex-shader", "pick-fragment-shader");

    posLoc  = gl.getAttribLocation(program, "vPosition");
    normLoc = gl.getAttribLocation(program, "vNormal");
    modelViewMatrixLoc  = gl.getUniformLocation(program, "modelViewMatrix");
    projectionMatrixLoc = gl.getUniformLocation(program, "projectionMatrix");
    normalMatrixLoc     = gl.getUniformLocation(program, "normalMatrix");
    lightPositionLoc    = gl.getUniformLocation(program, "lightPosition");
    colorLoc     = gl.getUniformLocation(program, "uColor");
    kaLoc        = gl.getUniformLocation(program, "ka");
    kdLoc        = gl.getUniformLocation(program, "kd");
    ksLoc        = gl.getUniformLocation(program, "ks");
    shininessLoc = gl.getUniformLocation(program, "shininess");
    unlitLoc     = gl.getUniformLocation(program, "uUnlit");
    twoSidedLoc  = gl.getUniformLocation(program, "uTwoSided");
    orthoLoc     = gl.getUniformLocation(program, "uOrtho");
    patternLoc   = gl.getUniformLocation(program, "uPattern");
    color2Loc    = gl.getUniformLocation(program, "uColor2");
    color3Loc    = gl.getUniformLocation(program, "uColor3");
    ringLoc         = gl.getUniformLocation(program, "uRing");
    ringStrengthLoc = gl.getUniformLocation(program, "uRingStrength");
    texCoordLoc     = gl.getAttribLocation(program, "vTexCoord");
    useTextureLoc   = gl.getUniformLocation(program, "uUseTexture");

    pickPosLoc   = gl.getAttribLocation(pickProgram, "vPosition");
    pickMVLoc    = gl.getUniformLocation(pickProgram, "modelViewMatrix");
    pickPLoc     = gl.getUniformLocation(pickProgram, "projectionMatrix");
    pickColorLoc = gl.getUniformLocation(pickProgram, "uPickColor");

    // 광원 세기는 바뀌지 않으므로 한 번만
    gl.useProgram(program);
    gl.uniform3fv(gl.getUniformLocation(program, "lightAmbient"),  flatten(light.ambient));
    gl.uniform3fv(gl.getUniformLocation(program, "lightDiffuse"),  flatten(light.diffuse));
    gl.uniform3fv(gl.getUniformLocation(program, "lightSpecular"), flatten(light.specular));

    // ---- 메시 (한 번만 GPU에 올림) ----
    sphereMesh = initSphereBuffers(gl, 32, 32);
    circleMesh = initCircleBuffer(gl, 4096);
    axisMesh   = initAxisBuffer(gl);
    // 고리 : 토성 반지름 1 기준 (1.3 ~ 2.3), 128분할 TRIANGLE_STRIP, 법선 (0,1,0)
    //  초기화 때 한 번만 GPU 버퍼에 올린다. 회전·크기는 매 프레임 행렬로만 바꾼다.
    ringMesh   = initRingBuffers(gl, saturn.ring.innerR, saturn.ring.outerR, saturn.ring.segments);

    // ---- 텍스처 ----
    //  샘플러 uTexture는 항상 텍스처 유닛 0을 읽도록 한 번만 지정 (uniform1i(…, 0))
    gl.uniform1i(gl.getUniformLocation(program, "uTexture"), 0);
    loadTextures();                      // 이미지는 비동기로 도착 → 도착 전에는 절차적 무늬로 그림

    // ---- 천체마다 picking ID와 부모 연결 ----
    assignIds(solarSystem, null);

    initInput();                         // 마우스, 키보드, UI, 창 크기 (input.js)

    lastTime = performance.now();
    render();
};

// ---------------------------------------------------------------------
// 텍스처 적용 3단계
//  1) 텍스처 지정   : 이미지 읽기(new Image) → 텍스처 객체에 할당(texImage2D)
//  2) 텍스처 좌표   : geometry.js의 구 메시가 정점마다 (s, t)를 가짐 → vTexCoord
//  3) 텍스처 매개변수 : wrapping, 필터링(밉맵)
// ---------------------------------------------------------------------

// 모든 천체의 이미지를 불러온다. 각 이미지는 다운로드가 끝나면 onload에서 텍스처로 만든다.
function loadTextures()
{
    var bodies = [];
    (function collect(b) { bodies.push(b); b.children.forEach(collect); })(solarSystem);

    bodies.forEach(function (body) {
        if (!body.texture) return;
        var image = new Image();
        image.onload = function () {
            body.tex = configureTexture(image);
            if (body.tex) console.log("텍스처 로드: " + body.name + " (" + image.width + "×" + image.height + ")");
        };
        image.onerror = function () {
            console.warn("텍스처를 불러오지 못했습니다: " + body.texture + " → 절차적 무늬로 표시");
        };
        image.src = body.texture;
    });
}

// 텍스처 객체 만들기와 매개변수 설정
//  - UNPACK_FLIP_Y_WEBGL : 이미지는 위→아래, 텍스처 t축은 아래→위라 뒤집어서 올린다
//  - generateMipmap      : 1/2, 1/4 … 크기의 축소본을 미리 만든다
//                          WebGL 1.0은 가로·세로가 2의 거듭제곱일 때만 가능 (2048×1024 → OK)
//  - MIN_FILTER = LINEAR_MIPMAP_LINEAR (삼선형) : 멀리서 작게 보일 때 밉맵 두 단계를 섞어 반짝임(앨리어싱) 감소
//      (NEAREST_MIPMAP_LINEAR보다 행성처럼 크게 축소되는 경우에 더 매끄럽다)
//  - MAG_FILTER = LINEAR : 가까이서 확대될 때 2×2 텍셀을 보간 (NEAREST면 텍셀이 네모로 보임)
//  - WRAP_S = REPEAT       : 경도 방향은 한 바퀴 이어지는 값이라 반복
//  - WRAP_T = CLAMP_TO_EDGE: 위도 방향은 극에서 끝나므로 반복하면 북극에 남극 색이 섞임 → 가장자리 고정
//  file://로 열면 브라우저 보안(교차 출처) 때문에 texImage2D가 실패할 수 있어 try/catch로 감싼다.
function configureTexture(image)
{
    var texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
    } catch (e) {
        console.warn("텍스처 업로드 실패 (로컬 웹 서버로 실행하세요): " + e.message);
        gl.deleteTexture(texture);
        return null;
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);   // 다른 텍스처(picking 등)에 영향이 없도록 원래대로
    return texture;
}

// 그리기 직전에 이 천체의 텍스처를 유닛 0에 연결하고, 셰이더에 사용 여부를 알린다
function useBodyTexture(tex)
{
    if (tex) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(useTextureLoc, 1);
    } else {
        gl.uniform1i(useTextureLoc, 0);
    }
}

// 씬 그래프를 깊이 우선으로 돌며 ID(1부터)와 부모를 기록
function assignIds(body, parent)
{
    body.parent = parent;
    body.id = bodiesById.length;         // 태양 1, 수성 2, 금성 3, 지구 4, 달 5, …
    bodiesById.push(body);
    for (var i = 0; i < body.children.length; i++) assignIds(body.children[i], body);
}

// ---------------------------------------------------------------------
// 천체의 월드 좌표 계산 (카메라 추적용)
//    월드 위치 = 부모 월드 위치 + R_y(공전각) · (r, 0, 0)
//  공전각이 우주 공간 기준이므로 그대로 쓰면 된다.
//  카메라 행렬을 만들기 "전에" 계산해야 추적 시점이 한 프레임 늦지 않는다.
// ---------------------------------------------------------------------
function updateWorldPositions(body, parentPos)
{
    var r = bodyOrbitRadius(body);
    var t = radians(orbitAngle(body, simDays));
    body.worldPos = vec3(parentPos[0] + r * Math.cos(t),
                         parentPos[1],
                         parentPos[2] - r * Math.sin(t));
    for (var i = 0; i < body.children.length; i++) {
        updateWorldPositions(body.children[i], body.worldPos);
    }
}

// ---------------------------------------------------------------------
// 그리기 도우미
// ---------------------------------------------------------------------

// 조명을 받는 메시 (구)
//  pattern : data.js의 { type, colors } 또는 null(무늬 없음, color 한 색)
//  tex     : 이 천체의 텍스처 객체 (아직 로드 전이면 undefined → 절차적 무늬)
function drawLit(M, mesh, color, material, twoSided, pattern, tex)
{
    bindMesh(gl, mesh, posLoc, normLoc, texCoordLoc);
    useBodyTexture(tex);
    gl.uniformMatrix4fv(modelViewMatrixLoc, false, flatten(M));
    gl.uniformMatrix3fv(normalMatrixLoc, false, flatten(normalMatrix(M, true)));
    if (pattern) {
        gl.uniform1i(patternLoc, PATTERN_IDS[pattern.type]);
        gl.uniform3fv(colorLoc,  flatten(pattern.colors[0]));
        gl.uniform3fv(color2Loc, flatten(pattern.colors[1]));
        gl.uniform3fv(color3Loc, flatten(pattern.colors[2]));
    } else {
        gl.uniform1i(patternLoc, 0);
        gl.uniform3fv(colorLoc, flatten(color));
    }
    gl.uniform1i(ringLoc, 0);                // 고리 무늬는 drawRing()에서만 켠다
    gl.uniform1i(unlitLoc, 0);
    gl.uniform1i(twoSidedLoc, twoSided ? 1 : 0);
    gl.uniform1f(kaLoc, material.ka);
    gl.uniform1f(kdLoc, material.kd);
    gl.uniform1f(ksLoc, material.ks);
    gl.uniform1f(shininessLoc, material.shininess);
    drawMesh(gl, mesh);
}

// 토성 고리 : 행성과 같은 Blinn-Phong 셰이더, uRing 플래그로 무늬만 분기
//  양면 조명(uTwoSided) 켬 → 위·아래 어느 쪽에서 봐도 밝게
function drawRing(M, ring)
{
    bindMesh(gl, ringMesh, posLoc, normLoc, texCoordLoc);   // 고리는 텍스처 좌표 없음 → 상수
    useBodyTexture(null);                                     // 고리는 절차적 무늬 (카시니 간극 등)
    gl.uniformMatrix4fv(modelViewMatrixLoc, false, flatten(M));
    gl.uniformMatrix3fv(normalMatrixLoc, false, flatten(normalMatrix(M, true)));
    gl.uniform1i(patternLoc, 0);
    gl.uniform1i(ringLoc, 1);
    gl.uniform1f(ringStrengthLoc, ring.strength);
    gl.uniform3fv(colorLoc,  flatten(ring.colors[0]));
    gl.uniform3fv(color2Loc, flatten(ring.colors[1]));
    gl.uniform1i(unlitLoc, 0);
    gl.uniform1i(twoSidedLoc, 1);
    gl.uniform1f(kaLoc, ring.material.ka);
    gl.uniform1f(kdLoc, ring.material.kd);
    gl.uniform1f(ksLoc, ring.material.ks);
    gl.uniform1f(shininessLoc, ring.material.shininess);
    drawMesh(gl, ringMesh);
    gl.uniform1i(ringLoc, 0);
}

// 조명 없이 색만 (태양, 궤도선, 자전축, 멀리서 본 점)
//  tex : 태양처럼 발광체에 텍스처를 입힐 때만 넘긴다 (없으면 color 한 색)
function drawUnlit(M, mesh, color, tex)
{
    bindMesh(gl, mesh, posLoc, normLoc, texCoordLoc);
    useBodyTexture(tex);
    gl.uniformMatrix4fv(modelViewMatrixLoc, false, flatten(M));
    gl.uniform3fv(colorLoc, flatten(color));
    gl.uniform1i(unlitLoc, 1);
    drawMesh(gl, mesh);
}

// picking : ID를 색으로 (R = ID/255)
function drawPick(M, mesh, id)
{
    bindMesh(gl, mesh, pickPosLoc, -1);
    gl.uniformMatrix4fv(pickMVLoc, false, flatten(M));
    gl.uniform4fv(pickColorLoc, flatten(vec4(id / 255.0, 0.0, 0.0, 1.0)));
    drawMesh(gl, mesh);
}

// 화면에서 pixels 픽셀 반지름으로 보이는 크기 (월드 단위)
//  M의 마지막 열 = 이 천체 중심의 눈 좌표 → 카메라까지 거리 d
//  1픽셀의 크기는 투영 방식에 따라 다르므로 camera.js의 unitsPerPixel()에 맡긴다
//  (picking의 최소 크기와 화면 표시의 최소 크기가 함께 쓴다)
function radiusForPixels(M, pixels)
{
    var d = Math.sqrt(M[0][3] * M[0][3] + M[1][3] * M[1][3] + M[2][3] * M[2][3]);
    return pixels * unitsPerPixel(d, canvas.height);
}

// ---------------------------------------------------------------------
// 씬 그래프 순회 (재귀)
//  picking = false : 일반 렌더링,  true : picking 패스 (같은 변환, 다른 셰이더)
//  parentOrbit     : 부모의 공전각 (우주 공간 기준, 도). 부모 프레임은 이미 이만큼 돌아가 있다.
//
//    MV = [부모 MV] · R_y(공전각 − 부모 공전각) · T(공전 반지름) · R_y(−공전각) · R_z(기울기) · R_y(자전각) · S(크기)
//         ↑ 궤도선은 여기서  └──────────── 자식에게 전파 ────────────┘ └────────── 그릴 때만 ──────────┘
//           (부모 공전 프레임)                                            ↑ 고리·자전축은 여기서 (자전 전)
//
//  왜 "공전각 − 부모 공전각" 인가
//   부모 프레임은 부모의 공전각만큼 이미 돌아가 있다. 여기에 달의 공전각(27.3일 주기)을 그대로 더하면
//   실제로는 지구 공전 + 달 공전만큼 돌아서 주기가 1/(1/27.3 + 1/365.2) ≈ 25.4일로 짧아진다.
//   부모 각을 빼야 우주 공간에서 정확히 27.3일에 한 바퀴 돈다.
//  왜 "R_y(−공전각)" 인가
//   위쪽 회전을 모두 더하면 (공전각 − 부모 공전각) + 부모 공전각 + … = 이 천체의 공전각.
//   그만큼 되돌리면 축 기울기·자전이 우주 공간 기준이 된다 (자전축 방향 고정 = 계절).
//   달은 자전각 = 공전각(둘 다 27.3일)이므로 공전 프레임 기준으로는 멈춰 있다 = 조석 고정.
//
//  ① 궤도선 : 부모 공전 프레임에서 S(공전 반지름) · 단위 원  → 부모 중심의 원
//  ② 고리   : [공전 프레임] → push → R(−공전각)·R(기울기) · R(고리 회전)·S(고리 크기) → pop
//             토성과 "같은 기울기"만 공유하고 토성의 자전·크기는 물려받지 않는다
//  ③ 행성   : [공전 프레임] → push → R(−공전각)·R(기울기) · R(자전)·S(크기) → pop
//  ④ 자전축 : 행성 블록 안, 자전 전(기울기 프레임)에서 S(크기) · y축 선분
// ---------------------------------------------------------------------
function drawBody(body, parentOrbit, picking)
{
    var orbit = orbitAngle(body, simDays);      // 우주 공간 기준 공전각
    var r     = bodyRadius(body);

    // [1] 부모 프레임 저장
    mvStack.push(modelView);

    // [①] 궤도선 : 아직 부모 공전 프레임(부모 중심)에 있을 때 그린다
    if (!picking && showOrbits && body.orbitKm > 0) {
        var R = bodyOrbitRadius(body);
        var orbitColor = (body === selectedBody) ? ORBIT_SELECTED_COLOR : ORBIT_COLOR;
        drawUnlit(mult(modelView, scaleMat(R, R, R)), circleMesh, orbitColor);
    }

    // [2] 공전 : 자식에게 물려줄 변환 (부모 프레임 기준 상대 각도로 회전)
    modelView = mult(modelView, rotate(orbit - parentOrbit, Y_AXIS));
    modelView = mult(modelView, translate(bodyOrbitRadius(body), 0.0, 0.0));

    // 지금 modelView = 이 천체의 "공전 프레임" (중심 위치까지만, 기울기·자전·크기 없음)

    // [②] 고리 : 공전 프레임 → push → 기울기 → 고리 회전·고리 크기 → pop
    //  토성 자전 R(자전)·S(토성 크기)를 거치지 않은 행렬에서 출발한다.
    //   - 자전을 물려받으면 고리가 토성과 같은 속도(0.45일)로 돌아 고리 주기 0.5일이 무시된다.
    //   - 크기를 물려받으면 고리 크기가 토성 크기에 "곱해져" 두 번 적용된다.
    //  기울기는 토성과 똑같은 R(−공전각)·R(기울기)를 쓰므로 고리는 항상 토성 적도면에 있다.
    if (body.ring) {
        mvStack.push(modelView);
        {
            modelView = mult(modelView, rotate(-orbit, Y_AXIS));         // 공전 회전 상쇄 (축 방향 고정)
            modelView = mult(modelView, rotate(body.tiltDeg, Z_AXIS));   // 토성과 같은 축 기울기
            modelView = mult(modelView, rotate(body.ring.spin, Y_AXIS)); // 고리 회전 (강체, 적도면 안에서)
            // 고리 크기 : 메시가 토성 반지름 1 기준이므로 토성의 실제 반지름(단위)만큼 키운다.
            //  값은 토성 반지름과 같지만, 토성의 S를 물려받는 것이 아니라 고리 자신의 크기 행렬이다.
            var ringScale = bodyRadius(body);
            var Mring = mult(modelView, scaleMat(ringScale, ringScale, ringScale));
            if (picking) drawPick(Mring, ringMesh, body.id);
            else         drawRing(Mring, body.ring);
        }
        modelView = mvStack.pop();                                       // 공전 프레임으로 복원
    }

    // [③] 행성 : 공전 프레임 → push → 기울기 → 자전 → 크기 → pop
    mvStack.push(modelView);
    {
        modelView = mult(modelView, rotate(-orbit, Y_AXIS));         // 쌓인 공전 회전 상쇄
        modelView = mult(modelView, rotate(body.tiltDeg, Z_AXIS));   // 축 기울기
        //  ↑ 여기가 "축 기울기 프레임" : 자전축은 자전하지 않으므로 여기서 그린다

        var S = scaleMat(r, r, r);

        if (!picking && showAxes) {                                  // [④] 자전축
            //  물체 좌표 y축 (−1.6 ~ +1.6)을 S(크기)로 키움 → 남극·북극을 관통해 바깥으로 0.6R씩 튀어나옴
            //  구 안쪽 부분은 z-buffer에 가려지고, 극 밖으로 나온 부분만 보인다.
            //  자전(R_y)보다 앞(기울기 프레임)에서 그리므로 선은 돌지 않고 기울어진 축 방향에 고정된다.
            drawUnlit(mult(modelView, S), axisMesh, AXIS_COLOR);
        }

        modelView = mult(modelView, rotate(spinAngle(body, simDays), Y_AXIS));   // 자전

        if (picking) {
            // picking은 항상 최소 PICK_MIN_PIXELS 보장 (화면 표시 토글과 무관하게 클릭 가능)
            var rp = Math.max(r, radiusForPixels(modelView, PICK_MIN_PIXELS));
            drawPick(mult(modelView, scaleMat(rp, rp, rp)), sphereMesh, body.id);
        } else {
            // 최소 표시 크기 : 실제 크기가 DISPLAY_MIN_PIXELS보다 작게 보일 때만 점으로 키움
            var rMin = showMinSize ? radiusForPixels(modelView, DISPLAY_MIN_PIXELS) : 0.0;
            if (r < rMin) {
                // 점(마커) : 조명 없이 행성 색 → 태양 반대편에서 봐도 점이 사라지지 않음
                drawUnlit(mult(modelView, scaleMat(rMin, rMin, rMin)), sphereMesh, body.color);
            } else if (body.isSun) {
                drawUnlit(mult(modelView, S), sphereMesh, body.color, body.tex);      // 태양 : 텍스처 발광
            } else {
                drawLit(mult(modelView, S), sphereMesh, body.color, body.material, false, body.pattern, body.tex);
            }
        }
    }
    // [4] 공전 프레임으로 복원 → 기울기·자전·크기는 자식에게 전파되지 않음
    modelView = mvStack.pop();

    // [5] 자식 천체
    for (var i = 0; i < body.children.length; i++) {
        drawBody(body.children[i], orbit, picking);
    }

    // [6] 부모 프레임 복원
    modelView = mvStack.pop();
}

// ---------------------------------------------------------------------
// 장면 전체 그리기 (일반 / picking 공통)
//  picking 패스는 input.js가 off-screen 프레임버퍼를 바인딩한 뒤 호출한다.
// ---------------------------------------------------------------------
function renderScene(picking)
{
    var P = getProjectionMatrix();
    var V = getViewMatrix();

    if (picking) {
        gl.useProgram(pickProgram);
        gl.uniformMatrix4fv(pickPLoc, false, flatten(P));
    } else {
        gl.useProgram(program);
        gl.uniformMatrix4fv(projectionMatrixLoc, false, flatten(P));
        // 직교 투영이면 시선 방향 E가 모든 점에서 (0,0,1)로 같다 (셰이더에서 처리)
        gl.uniform1i(orthoLoc, camera.ortho ? 1 : 0);
        // 광원 위치 (눈 좌표) = V · (태양 월드 위치 (0,0,0,1))
        var lightEye = lightBugDemo ? LIGHT_WORLD : multMatVec4(V, LIGHT_WORLD);
        gl.uniform4fv(lightPositionLoc, flatten(lightEye));
    }

    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    modelView = V;                       // 씬 그래프 루트 = 관측 행렬
    mvStack = [];
    drawBody(solarSystem, 0.0, picking);    // 루트(태양)의 부모 공전각은 0
}

// 탭이 숨겨지면 requestAnimationFrame이 멈춘다. 돌아왔을 때 그동안의 시간이 한꺼번에
// 더해지지 않도록 기준 시각을 다시 잡는다. (dt를 0.1초처럼 짧게 자르면
// 10 FPS 미만인 느린 컴퓨터에서 시간이 실제보다 느리게 흐른다)
document.addEventListener("visibilitychange", function () {
    lastTime = performance.now();
});

function render()
{
    // ---- 시간 (일) : 실제 경과 초 × 4 × 속도 배율 (음수면 역재생) ----
    var now = performance.now();
    var dt = (now - lastTime) / 1000.0;     // 프레임 간 실제 경과 시간 (초)
    lastTime = now;
    if (dt > 1.0) dt = 1.0;                 // 디버거 정지 등 비정상적으로 긴 간격만 막는 안전장치
    var dDays = paused ? 0.0 : dt * DAYS_PER_SECOND * speedMultiplier;   // 이번 프레임에 흐른 일수
    simDays += dDays;

    // 토성 고리 회전 : 이번 프레임 일수만큼 더하되 프레임당 최대 30° (data.js advanceRing)
    advanceRing(saturn.ring, dDays);

    updateWorldPositions(solarSystem, vec3(0, 0, 0));   // 추적 카메라가 쓰므로 V보다 먼저

    renderScene(false);
    updateHud();                         // 경과 일수 표시 (input.js)

    requestAnimFrame(render);
}
