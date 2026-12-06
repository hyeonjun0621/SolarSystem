// =====================================================================
// data.js : 천체 데이터 (실제 값) + 재질 + 광원   [비율 전환 버전]
//  - 크기와 거리는 실제 km 값을 그대로 적고, 화면 크기로 바꾸는 방식만 SCALE_MODE로 고른다.
//      기본 "real" : 실제 비율 (KM_PER_UNIT 하나로 나눔)
//      "view"     : 압축 비율 — 거리 로그, 크기 과장 (bodyRadius, bodyOrbitRadius)
//  - 시간 단위는 "일(day)"로 통일한다.
//      simDays += (프레임 간 실제 경과 초) × DAYS_PER_SECOND × speedMultiplier   (solar.js)
//      공전각 = 360 × simDays / 공전주기
//      자전각 = 360 × simDays / 자전주기 (× 자전 표시 배율)   (음수 주기 = 역방향 자전)
// =====================================================================

// ---- 비율 모드 ----
//  "real" : 실제 비율 (기본) — 크기·거리 모두 실제 km를 KM_PER_UNIT 하나로 나눔 (행성이 점보다 작아짐)
//  "view" : 압축 비율 — 거리는 로그, 크기는 0.45제곱으로 압축해 모든 행성이 한 화면에 보이게
//  패널의 "비율" 버튼으로 바꾼다. 주기(시간)는 두 모드 모두 실제 값 그대로.
var SCALE_MODE = "real";

// ---- 실제 비율 축척 ----
var KM_PER_UNIT = 1.0e6;      // 1 단위 = 100만 km  (지구 공전 반지름 ≈ 149.6 단위)

// ---- 압축 비율 설정 ("view" 모드) ----
//  거리 (태양 주위 행성) : 로그 비율
//      공전 반지름 = innerOrbit + orbitLogScale × ln(거리AU / refAU)
//      → 수성(0.387 AU) = 6, 지구 ≈ 17.8, 목성 ≈ 38, 해왕성(30.1 AU) ≈ 60
//      실제로는 해왕성이 수성보다 78배 멀지만 여기서는 10배. 순서와 "바깥일수록 멀다"는 유지
//  크기 : 과장 비율 (거듭제곱 압축)
//      반지름 = earthRadius × (실제 반지름 / 지구 반지름)^sizeExponent
//      → 지구 0.5, 수성 0.32, 목성 1.47, 토성 1.36  (실제는 목성이 지구의 11배, 여기서는 2.9배)
//      지수 0.45 < 1 이라 큰 것은 덜 크게, 작은 것은 덜 작게 → 크기 순서는 그대로
//  태양 : 같은 공식이면 4.1이라 수성 궤도(6)에 너무 붙으므로 따로 3으로 둔다
//  위성 : 부모 반지름 기준 로그 비율
//      공전 반지름 = 부모 반지름 × (moonBase + moonLogScale × ln(실제 거리 / 부모 실제 반지름))
//      → 달 ≈ 지구 반지름의 3.6배
var VIEW_SCALE = {
    sunRadius:     3.0,
    earthRadius:   0.5,
    sizeExponent:  0.45,
    innerOrbit:    6.0,
    orbitLogScale: 12.4,
    refAU:         0.387,
    moonBase:      1.5,
    moonLogScale:  0.5
};
var AU_IN_KM = 149597870.7;
var EARTH_RADIUS_KM = 6371.0;

// ---- 시간 ----
//  배율 1배일 때 현실 1초 = 4일
//  → 지구 1회 공전 365.2 / 4 ≈ 91초, 달 27.3 / 4 ≈ 7초, 수성 88 / 4 = 22초
var DAYS_PER_SECOND = 4;

// ---- 자전 표시 배율 (스트로보 효과 방지) ----
//  목성 자전 0.41일 → 1배속에서 초당 4 / 0.41 ≈ 9.8바퀴 = 60 FPS면 프레임당 약 59°.
//  프레임당 회전이 크면 눈에는 깜빡이거나 거꾸로 도는 것처럼 보인다 (마차 바퀴 효과).
//  자전 각속도에만 이 배율을 곱해 느리게 보여 준다. 공전·시간 흐름에는 영향 없음.
//  실제 비율로 보려면 useSpinDisplayScale을 false로 바꾼다.
var SPIN_DISPLAY_SCALE = 0.1;
var useSpinDisplayScale = true;   // true = 보기 좋은 비율 (기본), false = 실제 비율

// ---- 광원 (태양 위치의 점 광원) ----
//  Ia, Id, Is : 광원의 주변광 / 난반사 / 정반사 세기
//  거리에 따른 감쇠는 넣지 않는다 (실제 1/d² 이면 해왕성이 지구보다 900배 어두워 거의 안 보임)
var light = {
    ambient:  vec3(0.25, 0.25, 0.25),
    diffuse:  vec3(1.0, 1.0, 0.95),
    specular: vec3(1.0, 1.0, 1.0)
};

// ---------------------------------------------------------------------
// 천체 하나의 필드
//  name          : 이름
//  radiusKm      : 반지름 (km)
//  orbitKm       : 부모 중심으로부터의 공전 반지름 (km), 태양은 0
//  orbitDays     : 공전 주기 (일, 우주 공간 기준). 0이면 공전하지 않음 (태양)
//  rotationDays  : 자전 주기 (일, 우주 공간 기준). 음수면 역방향 자전 (금성, 천왕성)
//                  달처럼 자전 주기 = 공전 주기이면 항상 같은 면이 부모를 향한다 (조석 고정)
//  tiltDeg       : 자전축 기울기 (도, 0~90)
//                  역방향 자전은 음수 주기로 표현하므로 기울기는 90도 이하로 둔다.
//                  (177°처럼 90°를 넘기면 축이 뒤집혀 음수 주기와 겹쳐 다시 정방향이 됨)
//  color         : 기본 색 (RGB 0~1). 태양은 발광색. 멀리서 점으로 표시할 때도 이 색
//  texture       : 표면 텍스처 이미지 경로 (2048×1024 등장방형 지도, Solar System Scope, CC BY 4.0)
//                  solar.js가 시작할 때 불러와 body.tex(WebGL 텍스처 객체)에 저장한다.
//                  로드 전이나 실패 시에는 아래 pattern(절차적 무늬)으로 그린다.
//  pattern       : 표면 무늬 { type, colors: [색1, 색2, 색3] }  → 단편 셰이더 uPattern, uColor, uColor2, uColor3
//                  type : "earth"   바다(색1) + 대륙 얼룩(색2) + 극지방(색3)
//                         "mars"    붉은 바탕(색1) + 어두운 반점(색2) + 극관(색3)
//                         "bands"   가로 줄무늬 (밝은 띠 색1, 어두운 띠 색2)            — 토성
//                         "jupiter" 가로 줄무늬 + 대적점(색3)                         — 목성
//                         "blotch"  약한 얼룩 (바탕 색1, 얼룩 색2)                     — 나머지
//  material      : 재질 (Blinn-Phong 계수)
//                  ka        : 주변광 계수 — 밤쪽이 얼마나 보일지
//                  kd        : 난반사 계수 — 낮쪽 밝기
//                  ks        : 정반사 계수 — 하이라이트 세기 (암석은 작게, 바다·구름은 크게)
//                  shininess : 정반사 지수 α — 클수록 하이라이트가 작고 날카로움
//  isSun         : 태양 여부 (조명 없이 발광색 출력)
//  ring          : (토성만) 고리 정보 { innerR, outerR, segments, rotationDays, colors, strength, material }
//  children      : 이 천체를 중심으로 공전하는 자식 천체 (씬 그래프)
//  ※ id, parent, worldPos는 solar.js가 실행 중에 채운다
// ---------------------------------------------------------------------

var moon = {
    name: "달",
    radiusKm: 1737.4,
    orbitKm: 384400,
    orbitDays: 27.3,
    rotationDays: 27.3,         // 공전 주기와 같음 → 조석 고정
    tiltDeg: 6.68,
    color: vec3(0.75, 0.75, 0.72),
    texture: "textures/2k_moon.jpg",
    material: { ka: 0.10, kd: 0.90, ks: 0.02, shininess: 4.0 },     // 거친 암석, 하이라이트 거의 없음
    pattern: { type: "blotch", colors: [ vec3(0.78, 0.78, 0.75), vec3(0.45, 0.45, 0.44), vec3(0, 0, 0) ] },  // 바다(마리아)
    children: []
};

var mercury = {
    name: "수성",
    radiusKm: 2439.7,
    orbitKm: 57.909e6,
    orbitDays: 88.0,
    rotationDays: 58.6,
    tiltDeg: 0.03,
    color: vec3(0.6, 0.58, 0.55),
    texture: "textures/2k_mercury.jpg",
    material: { ka: 0.10, kd: 0.90, ks: 0.05, shininess: 8.0 },     // 암석
    pattern: { type: "blotch", colors: [ vec3(0.62, 0.6, 0.57), vec3(0.42, 0.4, 0.38), vec3(0, 0, 0) ] },
    children: []
};

var venus = {
    name: "금성",
    radiusKm: 6051.8,
    orbitKm: 108.21e6,
    orbitDays: 224.7,
    rotationDays: -243.0,       // 역방향 자전
    tiltDeg: 2.64,              // 실제 177.36° = 축을 뒤집은 2.64° + 역방향 자전
    color: vec3(0.9, 0.78, 0.5),
    texture: "textures/2k_venus_atmosphere.jpg",
    material: { ka: 0.10, kd: 0.95, ks: 0.20, shininess: 16.0 },    // 두꺼운 구름, 부드러운 하이라이트
    pattern: { type: "blotch", colors: [ vec3(0.92, 0.8, 0.52), vec3(0.78, 0.62, 0.38), vec3(0, 0, 0) ] },
    children: []
};

var earth = {
    name: "지구",
    radiusKm: 6371.0,
    orbitKm: 149.598e6,
    orbitDays: 365.2,
    rotationDays: 1.0,
    tiltDeg: 23.44,
    color: vec3(0.25, 0.45, 0.95),
    texture: "textures/2k_earth_daymap.jpg",
    material: { ka: 0.10, kd: 0.85, ks: 0.50, shininess: 40.0 },    // 바다 → 날카로운 하이라이트
    pattern: { type: "earth", colors: [ vec3(0.12, 0.3, 0.75), vec3(0.25, 0.55, 0.2), vec3(0.95, 0.96, 0.98) ] },
    children: [ moon ]
};

var mars = {
    name: "화성",
    radiusKm: 3389.5,
    orbitKm: 227.939e6,
    orbitDays: 687.0,
    rotationDays: 1.03,
    tiltDeg: 25.19,
    color: vec3(0.85, 0.4, 0.25),
    texture: "textures/2k_mars.jpg",
    material: { ka: 0.10, kd: 0.90, ks: 0.05, shininess: 8.0 },     // 먼지 덮인 암석
    pattern: { type: "mars", colors: [ vec3(0.82, 0.4, 0.22), vec3(0.42, 0.2, 0.12), vec3(0.95, 0.93, 0.9) ] },
    children: []
};

var jupiter = {
    name: "목성",
    radiusKm: 69911,
    orbitKm: 778.479e6,
    orbitDays: 4331,
    rotationDays: 0.41,
    tiltDeg: 3.13,
    color: vec3(0.85, 0.7, 0.55),
    texture: "textures/2k_jupiter.jpg",
    material: { ka: 0.10, kd: 0.90, ks: 0.15, shininess: 12.0 },    // 가스 행성, 넓고 약한 하이라이트
    pattern: { type: "jupiter", colors: [ vec3(0.92, 0.84, 0.7), vec3(0.68, 0.48, 0.32), vec3(0.78, 0.3, 0.2) ] },
    children: []
};

var saturn = {
    name: "토성",
    radiusKm: 58232,
    orbitKm: 1433.53e6,
    orbitDays: 10747,
    rotationDays: 0.45,
    tiltDeg: 26.73,
    color: vec3(0.92, 0.82, 0.6),
    texture: "textures/2k_saturn.jpg",
    material: { ka: 0.10, kd: 0.90, ks: 0.15, shininess: 12.0 },
    pattern: { type: "bands", colors: [ vec3(0.94, 0.86, 0.66), vec3(0.78, 0.66, 0.46), vec3(0, 0, 0) ] },
    // 고리 : 토성 적도면(자전축에 수직)에 놓이므로 토성과 같은 축 기울기 프레임에서 그린다
    //  innerR, outerR : 토성 반지름을 1로 했을 때의 안쪽·바깥쪽 반지름
    //                   안쪽 1.3 > 토성 표면 1.0 → 고리와 표면이 겹치지 않아 z-fighting(깜빡임) 없음
    //  rotationDays   : 고리 전체(강체)의 회전 주기 (일)
    //  colors         : 고리 색 2개 (밝은 띠, 어두운 띠) → uColor, uColor2
    //  strength       : 무늬 강도 (0 = 단색, 1 = 띠·밝기 변화 최대) → uRingStrength
    //  material       : 확산광 위주, 정반사는 낮게
    ring: {
        innerR: 1.3,
        outerR: 2.3,
        segments: 128,
        rotationDays: 0.5,
        colors: [ vec3(0.88, 0.80, 0.64), vec3(0.62, 0.54, 0.42) ],
        strength: 0.7,
        material: { ka: 0.15, kd: 0.85, ks: 0.1, shininess: 5.0 },
        spin: 0.0                   // 현재 회전각 (도). solar.js가 매 프레임 누적 (프레임당 최대 30°)
    },
    children: []
};

var uranus = {
    name: "천왕성",
    radiusKm: 25362,
    orbitKm: 2870.97e6,
    orbitDays: 30589,
    rotationDays: -0.72,        // 역방향 자전
    tiltDeg: 82.23,             // 실제 97.77° = 축을 뒤집은 82.23° + 역방향 자전 (옆으로 누움)
    color: vec3(0.6, 0.85, 0.9),
    texture: "textures/2k_uranus.jpg",
    material: { ka: 0.10, kd: 0.85, ks: 0.30, shininess: 24.0 },    // 메탄 대기, 매끈한 편
    pattern: { type: "blotch", colors: [ vec3(0.62, 0.86, 0.9), vec3(0.48, 0.74, 0.82), vec3(0, 0, 0) ] },
    children: []
};

var neptune = {
    name: "해왕성",
    radiusKm: 24622,
    orbitKm: 4498.40e6,
    orbitDays: 59800,
    rotationDays: 0.67,
    tiltDeg: 28.32,
    color: vec3(0.3, 0.45, 0.95),
    texture: "textures/2k_neptune.jpg",
    material: { ka: 0.10, kd: 0.85, ks: 0.30, shininess: 24.0 },
    pattern: { type: "blotch", colors: [ vec3(0.3, 0.45, 0.95), vec3(0.18, 0.28, 0.72), vec3(0, 0, 0) ] },
    children: []
};

var sun = {
    name: "태양",
    radiusKm: 696000,
    orbitKm: 0,
    orbitDays: 0,               // 공전하지 않음
    rotationDays: 25.4,
    tiltDeg: 7.25,
    color: vec3(1.0, 0.85, 0.3),          // 발광색
    texture: "textures/2k_sun.jpg",
    material: null,                       // 조명 계산을 하지 않으므로 재질 없음
    isSun: true,
    children: [ mercury, venus, earth, mars, jupiter, saturn, uranus, neptune ]
};

// 씬 그래프의 루트
var solarSystem = sun;

// ---------------------------------------------------------------------
// 단위 변환 함수
// ---------------------------------------------------------------------

// 그릴 때 쓸 반지름 (단위). 화면에서 너무 작을 때의 점 표시는 solar.js가 따로 처리
function bodyRadius(body)
{
    if (SCALE_MODE === "real") return body.radiusKm / KM_PER_UNIT;

    if (body.isSun) return VIEW_SCALE.sunRadius;
    return VIEW_SCALE.earthRadius *
           Math.pow(body.radiusKm / EARTH_RADIUS_KM, VIEW_SCALE.sizeExponent);
}

// 공전 반지름 (단위)
//  위성인지(부모가 태양이 아닌지)는 solar.js의 assignIds()가 채운 body.parent로 판단
function bodyOrbitRadius(body)
{
    if (SCALE_MODE === "real") return body.orbitKm / KM_PER_UNIT;
    if (!body.orbitKm) return 0.0;                         // 태양

    var parent = body.parent;
    if (parent && !parent.isSun) {                         // 위성 : 부모 크기 기준 로그 비율
        var ratio = body.orbitKm / parent.radiusKm;        // 달 : 60.3 (지구 반지름의 60배 거리)
        return bodyRadius(parent) *
               (VIEW_SCALE.moonBase + VIEW_SCALE.moonLogScale * Math.log(ratio));
    }
    var au = body.orbitKm / AU_IN_KM;                      // 행성 : 태양 거리 로그 비율
    return VIEW_SCALE.innerOrbit + VIEW_SCALE.orbitLogScale * Math.log(au / VIEW_SCALE.refAU);
}

// 공전각 (도) = 360 × simDays / 공전주기
//  "우주 공간(월드) 기준" 각도다. 달이면 지구의 공전과 상관없이 별을 기준으로 잰 각도.
//  solar.js는 부모 공전각을 빼서 계층 변환에 넣는다 (부모 프레임이 이미 그만큼 돌아가 있으므로).
function orbitAngle(body, simDays)
{
    if (!body.orbitDays) return 0.0;
    return 360.0 * simDays / body.orbitDays;
}

// ---------------------------------------------------------------------
// 고리 회전 (강체)
//  행성 자전은 360 × simDays / 주기 로 "절대 각"을 바로 계산하지만,
//  고리는 프레임당 회전량을 30°로 제한해야 하므로 각을 매 프레임 "더해 가는" 방식으로 만든다.
//    Δ각 = (360 / 고리 주기) × Δ일 × (관찰 모드면 SPIN_DISPLAY_SCALE)
//    Δ각을 ±RING_MAX_DEG_PER_FRAME 으로 자른 뒤 누적
//  ※ 0.5일 주기는 1배속에서 초당 8바퀴 = 60 FPS면 프레임당 48° → 실제 비율 모드에서는 잘림.
//    잘린 만큼 실제보다 느리게 보이지만, 그 대신 거꾸로 도는 것처럼 보이는 스트로보 효과가 없다.
//    (관찰 모드 ×0.1이면 1배속에서 프레임당 4.8°라 잘리지 않음. 10배속 이상에서만 안전장치로 동작)
// ---------------------------------------------------------------------
var RING_MAX_DEG_PER_FRAME = 30.0;

function ringDegPerDay(ring)
{
    var w = 360.0 / ring.rotationDays;
    return useSpinDisplayScale ? w * SPIN_DISPLAY_SCALE : w;
}

function advanceRing(ring, dDays)
{
    var delta = ringDegPerDay(ring) * dDays;
    if (delta >  RING_MAX_DEG_PER_FRAME) delta =  RING_MAX_DEG_PER_FRAME;
    if (delta < -RING_MAX_DEG_PER_FRAME) delta = -RING_MAX_DEG_PER_FRAME;   // 역재생도 같은 제한
    ring.spin = (ring.spin + delta) % 360.0;                                 // 값이 계속 커지지 않게
}

// 조석 고정 여부 : 자전 주기 = 공전 주기 (달)
function isTidallyLocked(body)
{
    return body.orbitDays > 0 && body.rotationDays === body.orbitDays;
}

// 자전각 (도) = 360 × simDays / 자전주기 × (자전 표시 배율)   (음수 주기면 음수 각 = 역방향)
//  우주 공간 기준 각도. solar.js에서 공전 회전을 상쇄한 뒤 적용한다.
//  조석 고정 천체(달)는 배율을 곱하지 않는다.
//   → 달 자전만 10배 느려지면 공전과 어긋나 지구에 보이는 면이 바뀌어 버리기 때문.
function spinAngle(body, simDays)
{
    var angle = 360.0 * simDays / body.rotationDays;
    if (useSpinDisplayScale && !isTidallyLocked(body)) angle *= SPIN_DISPLAY_SCALE;
    return angle;
}
