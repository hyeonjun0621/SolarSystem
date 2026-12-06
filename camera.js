// =====================================================================
// camera.js : 구면 좌표 기반 궤도(orbit) 카메라 + 원근/직교 투영 + 추적 시점
//             + 패닝(외적으로 화면 기준 축 계산), 줌, 리셋
//
//  카메라는 중심점(target) 주위의 구 표면 위에 있다.
//    r : 중심점에서 카메라까지 거리     (휠로 조절)
//    θ : 방위각(azimuth), y축 기준 회전  (좌우 드래그)
//    φ : 고도각(elevation), xz 평면에서 위로 올라간 각 (상하 드래그, ±89도 제한)
//
//  구면 좌표 → 직교 좌표 (y축이 위쪽):
//    eye.x = target.x + r · cosφ · sinθ
//    eye.y = target.y + r · sinφ
//    eye.z = target.z + r · cosφ · cosθ
//
//  φ를 ±89도로 제한하는 이유:
//    φ = ±90도면 시선 방향(target - eye)이 up 벡터 (0,1,0)과 평행해져
//    lookAt 내부의 외적이 0 벡터가 되고, 카메라 x축을 정할 수 없어 화면이 뒤집히거나 NaN이 생긴다.
// =====================================================================

var camera = {
    target: vec3(0.0, 0.0, 0.0),  // 바라보는 중심
    follow: null,                 // 지금 따라가는 천체 (null이면 target 고정)
    tracking: true,               // 추적 시점 켜짐/꺼짐 (켜져 있으면 천체를 선택할 때 따라감)
    up:     vec3(0.0, 1.0, 0.0),  // 위쪽 방향 (VUP)

    r:     6748.0,                // 거리 : 실제 비율에서 해왕성 궤도까지 보이는 거리 (= homeDistance())
    theta: 0.0,                   // 방위각 (도)
    phi:   25.0,                  // 고도각 (도)

    minR:  1.05,                  // 태양 반지름(실제 비율 0.696)의 1.5배 → 태양 안으로 들어가지 않게
    maxR:  20000.0,
    minPhi: -89.0,
    maxPhi:  89.0,

    ortho:  false,                // false = 원근 투영, true = 직교 투영
    fovy:   45.0,                 // 수직 시야각 (도)
    aspect: 1.0                   // 가로/세로 비 : 창 크기가 바뀔 때 input.js가 갱신
};

// 각도·거리를 허용 범위로 자른다
function clampCamera()
{
    if (camera.phi > camera.maxPhi) camera.phi = camera.maxPhi;
    if (camera.phi < camera.minPhi) camera.phi = camera.minPhi;
    if (camera.r   > camera.maxR)   camera.r   = camera.maxR;
    if (camera.r   < camera.minR)   camera.r   = camera.minR;
    camera.theta = camera.theta % 360.0;    // 값이 무한히 커지지 않게
}

// ---------------------------------------------------------------------
// 추적 시점
//  body = null : 전체 보기 (태양 중심, 해왕성 궤도까지 보이는 거리)
//  body ≠ null : 그 천체를 중심으로 궤도 카메라
//                거리 = 천체 크기(고리 포함)의 5배, 최소 거리 = 반지름의 1.2배
//  θ, φ는 그대로 두어 보던 방향을 유지한다.
//  매 프레임 getViewMatrix()가 target을 천체의 현재 위치로 옮기므로 공전해도 화면 가운데 유지.
// ---------------------------------------------------------------------
// 전체 보기 거리 : 가장 바깥 궤도(해왕성)의 약 2.5배 → 모드가 바뀌어도 태양계 전체가 화면에 들어옴
//  실제 비율 : 4498 × 1.5 ≈ 6748,  압축 비율 : 60 × 2.5 = 150
function homeDistance()
{
    var outer = bodyOrbitRadius(neptune);
    return SCALE_MODE === "real" ? outer * 1.5 : outer * 2.5;
}

function focusOn(body)
{
    if (!body) {
        camera.follow = null;
        camera.target = vec3(0.0, 0.0, 0.0);
        camera.r      = homeDistance();
        camera.minR   = bodyRadius(sun) * 1.5;   // 태양 안으로 들어가지 않게
        return;
    }
    var R = bodyRadius(body);
    var extent = body.ring ? R * body.ring.outerR : R;     // 고리 바깥 반지름 = 토성 반지름 × outerR
    camera.follow = body;
    camera.minR   = R * 1.2;
    camera.r      = extent * 5.0;
}

// 추적 해제 : 중심을 지금 위치에 고정 (천체는 공전하며 화면 밖으로 지나감)
function stopFollowing()
{
    camera.follow = null;
    // target은 이전 프레임의 worldPos 배열을 그대로 가리키는데,
    // updateWorldPositions가 매 프레임 "새 배열"을 만들어 넣으므로 여기서 자동으로 고정된다.
}

// ---------------------------------------------------------------------
// 초기 위치로 리셋 (더블클릭 / R 키)
//  추적도 풀고 태양 중심 전체 보기로 돌아간다. 선택(정보 패널)과 투영 방식은 그대로 둔다.
// ---------------------------------------------------------------------
var CAMERA_HOME = { theta: 0.0, phi: 25.0 };   // 거리는 비율 모드에 따라 homeDistance()

function resetCamera()
{
    focusOn(null);                        // follow 해제, target = 원점, r·minR 초기화
    camera.r     = homeDistance();
    camera.theta = CAMERA_HOME.theta;
    camera.phi   = CAMERA_HOME.phi;
}

// ---------------------------------------------------------------------
// 확대/축소 : 휠 한 칸마다 r에 0.9(가까이) 또는 1.1(멀리)을 곱한다
//  더하기가 아니라 곱하기라서 r이 1이든 5000이든 한 칸의 체감 비율이 같다.
// ---------------------------------------------------------------------
function zoomCamera(zoomIn)
{
    camera.r *= zoomIn ? 0.9 : 1.1;
    clampCamera();                        // minR ~ maxR
}

// ---------------------------------------------------------------------
// 패닝(평행 이동) : 바라보는 점 at(= camera.target)을 화면 기준 좌우·위아래로 옮긴다
//  dxPixels, dyPixels : 마우스 이동량 (화면 픽셀, 오른쪽·아래가 +)
//
//  1) 시선 방향  forward = normalize(at − eye)
//  2) 오른쪽     right   = normalize(forward × up)
//       외적 결과는 두 벡터에 모두 수직 → 화면의 가로 방향
//       (forward가 −z, up이 +y면 (−z)×(+y) = +x : 오른손 법칙으로 오른쪽)
//  3) 화면 위쪽  up'     = right × forward
//       up(0,1,0)은 카메라가 기울어 있으면 화면 위쪽과 다르다.
//       right와 forward 모두에 수직인 벡터를 다시 구해야 정확한 "화면 위쪽"이 된다.
//       (right·forward 둘 다 단위 벡터이고 서로 수직이므로 결과도 단위 벡터)
//  4) 이동량     1픽셀 = unitsPerPixel(r)  (거리 r에서 화면 1픽셀이 덮는 월드 크기)
//       → r에 비례: 멀리서는 크게, 가까이서는 작게 움직여서 마우스 아래 점이 커서를 따라온다.
//  5) 손으로 장면을 잡아 끄는 느낌이 되도록
//       마우스를 오른쪽으로 끌면 장면이 오른쪽으로 → at은 왼쪽으로 (−right)
//       마우스를 아래로 끌면 장면이 아래로      → at은 위로    (+up')
//  eye는 따로 옮기지 않는다. eye = at + 구면좌표 오프셋이라 at이 움직이면 eye도 같이 평행 이동한다.
//  추적 중(follow ≠ null)에는 at이 매 프레임 행성 위치로 덮어써지므로 패닝하지 않는다.
// ---------------------------------------------------------------------
function panCamera(dxPixels, dyPixels, screenHeight)
{
    if (camera.follow) return false;      // 추적 모드에서는 패닝 비활성

    var eye     = getEyePosition();
    var forward = normalize(subtract(camera.target, eye));
    var right   = normalize(cross(forward, camera.up));
    var upv     = cross(right, forward);

    var k  = unitsPerPixel(camera.r, screenHeight);   // 픽셀 → 월드 단위
    var ax = -dxPixels * k;                            // right 방향 이동량
    var ay =  dyPixels * k;                            // up' 방향 이동량

    // at ← at + ax·right + ay·up'   (새 vec3를 만들어 다른 배열을 건드리지 않게)
    camera.target = vec3(
        camera.target[0] + ax * right[0] + ay * upv[0],
        camera.target[1] + ax * right[1] + ay * upv[1],
        camera.target[2] + ax * right[2] + ay * upv[2]
    );
    return true;
}

// 구면 좌표 (r, θ, φ) → 카메라 위치 eye (월드 좌표)
//  eye = at + r·(cosφ·sinθ, sinφ, cosφ·cosθ)  → getViewMatrix()에서 lookAt(eye, at, up)
function getEyePosition()
{
    var t = radians(camera.theta);
    var p = radians(camera.phi);
    var c = camera.target;
    return vec3(
        c[0] + camera.r * Math.cos(p) * Math.sin(t),
        c[1] + camera.r * Math.sin(p),
        c[2] + camera.r * Math.cos(p) * Math.cos(t)
    );
}

// 관측 행렬 V : 월드 좌표 → 눈 좌표
//  lookAt(eye, at, up) : 카메라를 원점으로 옮기고, 시선이 -z를 향하도록 돌린다
//  V = R · T(-eye)  → 씬 그래프 순회는 modelView = V 에서 시작한다
function getViewMatrix()
{
    // 추적 중이면 중심을 그 천체의 현재 월드 위치로 (solar.js의 updateWorldPositions가 먼저 계산)
    if (camera.follow && camera.follow.worldPos) camera.target = camera.follow.worldPos;
    return lookAt(getEyePosition(), camera.target, camera.up);
}

// near/far 자동 조정
//  실제 비율 태양계는 크기 범위가 매우 넓다 (지구 반지름 0.006 ~ 해왕성 궤도 4500).
//  → 카메라 거리 r에 비례해 near를 정하고, far는 태양계 전체를 덮도록 잡는다.
function getNearFar()
{
    return { near: camera.r * 0.01, far: camera.r + 10000.0 };
}

// 직교 투영에서 화면 세로 절반이 덮는 크기
//  원근 투영에서 target 거리(r)의 화면 세로 절반 = r · tan(fovy/2)
//  같은 값을 쓰면 투영을 바꿔도 target 근처 물체의 크기가 그대로 유지되고, 휠 줌(r)도 그대로 동작한다.
function orthoHalfHeight()
{
    return camera.r * Math.tan(radians(camera.fovy) / 2.0);
}

// 투영 행렬 P : 눈 좌표 → 클립 좌표
//  원근 : perspective(fovy, aspect, near, far)  → 멀수록 작게 (원근 나눗셈 w = -z)
//  직교 : ortho(left, right, bottom, top, near, far) → 거리와 무관하게 같은 크기 (w = 1)
function getProjectionMatrix()
{
    var nf = getNearFar();
    if (camera.ortho) {
        var h = orthoHalfHeight();
        var w = h * camera.aspect;
        return ortho(-w, w, -h, h, nf.near, nf.far);
    }
    return perspective(camera.fovy, camera.aspect, nf.near, nf.far);
}

// 눈에서 거리 d인 곳에서 화면 1픽셀이 몇 단위인지
//  원근 : 거리 d의 화면 세로 = 2·d·tan(fovy/2) → 멀수록 1픽셀이 커짐
//  직교 : 화면 세로 = 2·halfHeight 로 거리와 무관
//  (최소 표시 크기, picking 최소 크기 계산에 사용)
function unitsPerPixel(d, screenHeight)
{
    var visibleHeight = camera.ortho
        ? 2.0 * orthoHalfHeight()
        : 2.0 * d * Math.tan(radians(camera.fovy) / 2.0);
    return visibleHeight / screenHeight;
}
