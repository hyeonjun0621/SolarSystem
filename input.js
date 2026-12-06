// =====================================================================
// input.js : 마우스·키보드·UI 이벤트, 색상 기반 picking, 정보 패널
//
//  마우스 조작
//   왼쪽 드래그              : 궤도 회전 (θ, φ)
//   오른쪽 드래그 / Shift+왼쪽 : 패닝 (at 평행 이동, 추적 중에는 비활성)
//   휠                       : 확대/축소 (r × 0.9 / 1.1)
//   클릭 (이동 5픽셀 이하)    : picking
//   더블클릭                  : 시점 초기화
//
//  "상대적 입력" : 마우스의 절대 위치가 아니라 직전 이벤트와의 차이(dx, dy)로 카메라를 바꾼다.
// =====================================================================

var ROTATE_SPEED = 0.3;     // 드래그 1픽셀당 회전 각 (도)
var CLICK_SLOP   = 5;       // mousedown~mouseup 이동이 이 픽셀 이하면 드래그가 아니라 "클릭"

var dragMode = null;        // null(드래그 아님) | "rotate" | "pan"
var lastMouseX = 0, lastMouseY = 0;
var downX = 0, downY = 0;

// picking용 off-screen 프레임버퍼
var pickFBO = null, pickTexture = null, pickDepth = null;
var pickWidth = 0, pickHeight = 0;

var AU_KM = 149597870.7;    // 1 천문단위 (km)

// solar.js의 init()에서 WebGL 준비가 끝난 뒤 한 번 호출
function initInput()
{
    // ================= 마우스 =================
    // 드래그 시작 : canvas 위에서만 (패널 위에서 누르면 시작되지 않음)
    canvas.addEventListener("mousedown", function (e) {
        if (e.button === 0)      dragMode = e.shiftKey ? "pan" : "rotate";   // 왼쪽 (+Shift = 패닝)
        else if (e.button === 2) dragMode = "pan";                           // 오른쪽
        else return;                                                         // 가운데 버튼 등은 무시
        e.preventDefault();                // 드래그 중 글자 선택 방지
        lastMouseX = downX = e.clientX;
        lastMouseY = downY = e.clientY;
        canvas.style.cursor = (dragMode === "pan") ? "move" : "grabbing";
    });

    // 드래그 중 : window에 등록해야 마우스가 canvas 밖으로 나가도 계속 따라감
    window.addEventListener("mousemove", function (e) {
        if (!dragMode) return;
        var dx = e.clientX - lastMouseX;   // 상대적 입력 : 직전 위치와의 차이
        var dy = e.clientY - lastMouseY;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;

        if (dragMode === "rotate") {
            camera.theta -= dx * ROTATE_SPEED;   // 좌우 → 방위각 θ
            camera.phi   += dy * ROTATE_SPEED;   // 상하 → 고도각 φ
            clampCamera();                       // φ를 ±89도로 제한 → 카메라가 뒤집히지 않음
        } else {
            panCamera(dx, dy, canvas.height);    // 추적 중이면 camera.js에서 무시
        }
    });

    // 드래그 끝 : window에 등록 → canvas 밖에서 버튼을 놓아도 드래그가 끝난다
    window.addEventListener("mouseup", function (e) {
        if (!dragMode) return;
        var mode = dragMode;
        dragMode = null;
        canvas.style.cursor = "grab";

        // 클릭 판정 : 누른 곳에서 5픽셀 이내에서 놓은 "왼쪽 회전 드래그"만 picking
        var moved = Math.max(Math.abs(e.clientX - downX), Math.abs(e.clientY - downY));
        if (mode === "rotate" && e.button === 0 && moved <= CLICK_SLOP) {
            var rect = canvas.getBoundingClientRect();
            pickAt(e.clientX - rect.left, e.clientY - rect.top);
        }
    });

    // 오른쪽 버튼으로 패닝할 때 브라우저 메뉴가 뜨지 않게
    canvas.addEventListener("contextmenu", function (e) { e.preventDefault(); });

    // 더블클릭 : 시점 초기화
    canvas.addEventListener("dblclick", function (e) {
        e.preventDefault();
        resetCamera();
    });

    // 휠 : 한 칸마다 r × 0.9 (앞으로) / × 1.1 (뒤로), 최소·최대 거리는 clampCamera()
    //  passive:false + preventDefault : 페이지 스크롤/브라우저 확대를 막는다
    canvas.addEventListener("wheel", function (e) {
        e.preventDefault();
        if (e.deltaY !== 0) zoomCamera(e.deltaY < 0);
    }, { passive: false });

    // ================= 패널 =================
    //  패널은 canvas 위에 겹쳐 있다. 패널 위에서 일어난 마우스 이벤트가 위로 올라가
    //  카메라를 움직이지 않도록 전파를 막는다. (휠은 패널 안 스크롤에는 그대로 쓰인다)
    //  mouseup은 막지 않는다 : canvas에서 시작한 드래그를 패널 위에서 놓았을 때
    //  window의 mouseup이 받아야 드래그가 끝난다.
    var panel = document.getElementById("panel");
    ["mousedown", "wheel", "dblclick", "contextmenu"].forEach(function (type) {
        panel.addEventListener(type, function (e) { e.stopPropagation(); });
    });

    var collapseBtn = document.getElementById("collapseBtn");
    collapseBtn.addEventListener("click", function () { togglePanel(); collapseBtn.blur(); });

    // ================= UI =================
    var playBtn = document.getElementById("playBtn");
    playBtn.addEventListener("click", function () {
        togglePause();
        playBtn.blur();                    // 포커스가 남으면 스페이스가 버튼을 또 눌러 두 번 토글됨
    });

    var slider = document.getElementById("speedSlider");
    slider.addEventListener("input", function () {
        speedMultiplier = parseFloat(slider.value);
        updateSpeedLabel();
    });
    slider.addEventListener("change", function () { slider.blur(); });
    updateSpeedLabel();
    updateSpinNotice();
    updateScaleNotice();

    // 비율 모드 체크박스 : 체크 안 함 = 실제 비율(기본), 체크 = 압축 비율
    var compressCheck = document.getElementById("compressCheck");
    compressCheck.addEventListener("change", function () {
        setScaleMode(compressCheck.checked ? "view" : "real");
        compressCheck.blur();              // 포커스가 남으면 Space가 체크박스를 또 누름
    });

    // 천체 정보 : 따로 접기(─/+) / 닫기(✕)
    var infoCollapseBtn = document.getElementById("infoCollapseBtn");
    infoCollapseBtn.addEventListener("click", function () { toggleInfoCollapse(); infoCollapseBtn.blur(); });
    var infoCloseBtn = document.getElementById("infoCloseBtn");
    infoCloseBtn.addEventListener("click", function () { closeInfo(); infoCloseBtn.blur(); });

    var orbitCheck = document.getElementById("orbitCheck");
    orbitCheck.addEventListener("change", function () {
        showOrbits = orbitCheck.checked;
        orbitCheck.blur();
    });

    var trackBtn = document.getElementById("trackBtn");
    trackBtn.addEventListener("click", function () { toggleTracking(); trackBtn.blur(); });

    var projBtn = document.getElementById("projBtn");
    projBtn.addEventListener("click", function () { toggleProjection(); projBtn.blur(); });

    // 자전축 표시
    var axisCheck = document.getElementById("axisCheck");
    axisCheck.addEventListener("change", function () {
        showAxes = axisCheck.checked;
        axisCheck.blur();
    });

    // 최소 표시 크기 : 끄면 순수 실제 비율 (전체 보기에서 행성이 안 보임)
    var minSizeCheck = document.getElementById("minSizeCheck");
    minSizeCheck.addEventListener("change", function () {
        showMinSize = minSizeCheck.checked;
        minSizeCheck.blur();
    });

    // ================= 키보드 =================
    window.addEventListener("keydown", function (e) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;   // Ctrl+R(새로고침) 같은 브라우저 단축키는 그대로
        var k = e.key.toLowerCase();
        if (e.code === "Space") {
            e.preventDefault();            // 페이지 스크롤 방지
            togglePause();
        } else if (k >= "1" && k <= "8") {
            selectBody(sun.children[parseInt(k) - 1]);   // 1 수성 … 8 해왕성
        } else if (k === "0" || k === "escape") {
            selectBody(null);              // 선택 해제 + 전체 보기
        } else if (k === "t") {
            toggleTracking();
        } else if (k === "p") {
            toggleProjection();
        } else if (k === "r") {
            resetCamera();                 // 시점 초기화
        } else if (k === "h") {
            togglePanel();                 // 패널 접기/펴기
        }
    });

    // ================= 창 크기 =================
    window.addEventListener("resize", onResize);
    onResize();

    canvas.style.cursor = "grab";
}

function togglePause()
{
    paused = !paused;
    document.getElementById("playBtn").textContent = paused ? "재생" : "일시정지";
}

// 속도 표시 : "1.0배 · 1초 = 4.0일"
//  현실 1초 동안 흐르는 일수 = DAYS_PER_SECOND(4) × 배율. 음수면 역재생.
function updateSpeedLabel()
{
    var daysPerSec = DAYS_PER_SECOND * speedMultiplier;
    document.getElementById("speedValue").textContent =
        speedMultiplier.toFixed(1) + "배 · 1초 = " + daysPerSec.toFixed(1) + "일";
}

// 자전 표시 배율 안내 : 화면의 자전이 실제보다 느리다는 사실을 알린다
//  배율은 data.js의 SPIN_DISPLAY_SCALE (0.1 → "실제의 0.1배 (10배 느리게)")
//  useSpinDisplayScale = false(실제 비율)면 안내를 비워서 숨긴다 (CSS .notice:empty)
function updateSpinNotice()
{
    var el = document.getElementById("spinNotice");
    if (!useSpinDisplayScale) { el.textContent = ""; return; }
    var slower = Math.round(1 / SPIN_DISPLAY_SCALE);
    el.textContent = "※ 자전 속도는 실제의 " + SPIN_DISPLAY_SCALE + "배(" + slower +
                     "배 느리게)로 표시됩니다. 공전과 시간 흐름은 실제 비율 그대로이며, " +
                     "달은 항상 같은 면이 지구를 향하도록 실제 속도로 자전합니다.";
}

// 비율 모드 바꾸기
//  크기·거리가 수십 배 달라지므로 카메라 거리도 새 비율에 맞춰 다시 잡는다.
//  추적 중이면 그 천체 기준으로, 아니면 전체 보기로. 보던 방향(θ, φ)은 그대로 둔다.
function setScaleMode(mode)
{
    SCALE_MODE = mode;
    updateWorldPositions(solarSystem, vec3(0, 0, 0));   // 새 비율로 위치 다시 계산
    if (camera.follow) focusOn(camera.follow);
    else               focusOn(null);
    updateScaleNotice();
}

// 크기·거리 비율 안내 (체크박스 상태도 모드에 맞춤)
function updateScaleNotice()
{
    var real = (SCALE_MODE === "real");
    document.getElementById("compressCheck").checked = !real;
    document.getElementById("scaleNotice").textContent = real
        ? "※ 크기·거리가 실제 비율입니다. 행성이 매우 작아 멀리서는 점으로만 보입니다. " +
          "\"압축 비율로 보기\"를 켜면 모든 행성을 한 화면에서 볼 수 있습니다."
        : "※ 크기·거리를 압축한 비율입니다. 거리는 로그 비율(해왕성이 수성보다 실제 78배 → 10배), " +
          "크기는 과장 비율(목성이 지구보다 실제 11배 → 2.9배)이며 순서는 실제와 같습니다.";
}

// 천체 정보 접기/펴기 : 이름 줄만 남기고 표를 접는다 (다른 천체를 선택해도 접힌 상태 유지)
function toggleInfoCollapse()
{
    var section = document.getElementById("infoSection");
    var collapsed = section.classList.toggle("collapsed");
    document.getElementById("infoCollapseBtn").textContent = collapsed ? "+" : "─";
}

// 천체 정보 닫기 : 정보만 숨긴다. 선택·추적·궤도선 강조는 그대로
//  (다른 천체를 선택하거나 같은 천체를 다시 선택하면 다시 나타난다)
function closeInfo()
{
    document.getElementById("infoSection").style.display = "none";
}

// 패널 접기/펴기 : .collapsed 클래스만 바꾸고, 애니메이션은 CSS transition이 처리
function togglePanel()
{
    var panel = document.getElementById("panel");
    var collapsed = panel.classList.toggle("collapsed");
    document.getElementById("collapseBtn").textContent = collapsed ? "+" : "─";
}

// 추적 시점 켜기/끄기
//  켜기 : 선택한 천체가 있으면 바로 그 천체로 이동해서 따라간다
//  끄기 : 카메라 중심을 지금 위치에 고정 → 천체는 공전하며 화면을 지나간다
function toggleTracking()
{
    camera.tracking = !camera.tracking;
    if (camera.tracking) {
        if (selectedBody) focusOn(selectedBody);
    } else {
        stopFollowing();
    }
    document.getElementById("trackBtn").textContent = camera.tracking ? "추적: 켜짐" : "추적: 꺼짐";
}

// 원근 ↔ 직교 투영
function toggleProjection()
{
    camera.ortho = !camera.ortho;
    document.getElementById("projBtn").textContent = camera.ortho ? "직교 투영" : "원근 투영";
}

// ---------------------------------------------------------------------
// 창 크기 대응 : 그리기 버퍼 크기, viewport, 투영 aspect
//  (picking 프레임버퍼는 pickAt()에서 크기가 다르면 다시 만든다)
// ---------------------------------------------------------------------
function onResize()
{
    var w = canvas.clientWidth;
    var h = canvas.clientHeight;
    if (h === 0) return;

    canvas.width  = w;
    canvas.height = h;
    gl.viewport(0, 0, w, h);
    camera.aspect = w / h;
}

// ---------------------------------------------------------------------
// picking용 off-screen 프레임버퍼
//  색 : RGBA / UNSIGNED_BYTE 텍스처 → readPixels로 0~255 정수를 정확히 읽을 수 있다
//       (RGBA4 렌더버퍼는 채널당 4비트라 ID가 뭉개지므로 쓰지 않음)
//  깊이 : 16비트 렌더버퍼 → picking에서도 앞에 있는 천체가 이기도록 z-buffer 필요
// ---------------------------------------------------------------------
function ensurePickFramebuffer()
{
    if (pickFBO && pickWidth === canvas.width && pickHeight === canvas.height) return;

    if (pickFBO) {                         // 창 크기가 바뀌었으면 지우고 다시 생성
        gl.deleteFramebuffer(pickFBO);
        gl.deleteTexture(pickTexture);
        gl.deleteRenderbuffer(pickDepth);
    }
    pickWidth  = canvas.width;
    pickHeight = canvas.height;

    pickTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, pickTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, pickWidth, pickHeight, 0,
                  gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);   // 2의 거듭제곱이 아닌 크기
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    pickDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, pickDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, pickWidth, pickHeight);

    pickFBO = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, pickFBO);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, pickTexture, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, pickDepth);

    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        console.error("picking 프레임버퍼가 완전하지 않습니다");
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

// ---------------------------------------------------------------------
// 색상 기반 picking
//  1) off-screen 프레임버퍼를 바인딩하고 배경을 (0,0,0)으로 지운다
//  2) 같은 씬 그래프를 picking 셰이더로 그린다 : 천체마다 색 = (ID/255, 0, 0)
//  3) 클릭한 픽셀 하나를 readPixels로 읽어 R 값 = ID
//  4) 기본 프레임버퍼(화면)로 되돌린다  → 화면에는 picking 색이 보이지 않는다
//  마우스 y는 위에서 아래로, WebGL 픽셀 y는 아래에서 위로 증가하므로 뒤집는다.
// ---------------------------------------------------------------------
function pickAt(x, y)
{
    ensurePickFramebuffer();

    gl.bindFramebuffer(gl.FRAMEBUFFER, pickFBO);
    gl.viewport(0, 0, pickWidth, pickHeight);
    renderScene(true);

    var pixel = new Uint8Array(4);
    gl.readPixels(Math.floor(x), Math.floor(pickHeight - y - 1), 1, 1,
                  gl.RGBA, gl.UNSIGNED_BYTE, pixel);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);

    var id = pixel[0];
    var body = bodiesById[id] || null;
    console.log("picking: (" + Math.floor(x) + ", " + Math.floor(y) + ") → ID " + id +
                (body ? " " + body.name : " (배경)"));
    if (body) selectBody(body);            // 빈 곳 클릭은 무시 (전체 보기는 0 / Esc)
    return body;
}

// ---------------------------------------------------------------------
// 천체 선택 : 정보 패널 + 궤도선/자전축 강조 + (추적이 켜져 있으면) 따라가기
//  body = null 이면 선택 해제 + 전체 보기
// ---------------------------------------------------------------------
function selectBody(body)
{
    selectedBody = body;
    if (!body || camera.tracking) focusOn(body);
    showInfo(body);
}

// ---------------------------------------------------------------------
// 정보 패널
// ---------------------------------------------------------------------
function fmt(n, digits)
{
    return n.toLocaleString("ko-KR", { maximumFractionDigits: digits });
}

function showInfo(body)
{
    var panel = document.getElementById("infoSection");
    if (!body) { panel.style.display = "none"; return; }

    var rows = [];
    rows.push(["반지름", fmt(body.radiusKm, 0) + " km"]);
    if (body.orbitKm > 0) {
        var around = body.parent ? body.parent.name : "";
        var dist = body.parent === sun
            ? fmt(body.orbitKm / AU_KM, 3) + " AU"
            : fmt(body.orbitKm, 0) + " km";
        rows.push([around + "까지 거리", dist]);
        rows.push(["공전 주기", fmt(body.orbitDays, 1) + " 일"]);
        // 배율 1배에서 한 바퀴 도는 데 걸리는 실제 시간 = 공전주기 / 4
        rows.push(["1회 공전 (1배)", fmt(body.orbitDays / DAYS_PER_SECOND, 1) + " 초"]);
        // 매 프레임 바뀌는 값은 id를 붙여 updateHud()에서 갱신
        rows.push(["공전 횟수", "<span id='infoOrbitCount'></span>"]);
    }
    var rot = Math.abs(body.rotationDays);
    var rotText = rot < 2 ? fmt(rot * 24, 1) + " 시간" : fmt(rot, 1) + " 일";
    if (body.rotationDays < 0) rotText += " (역방향)";
    if (body.orbitKm > 0 && body.rotationDays === body.orbitDays) rotText += " (조석 고정)";
    rows.push(["자전 주기", rotText]);
    rows.push(["자전축 기울기", fmt(body.tiltDeg, 2) + "°"]);
    if (body.ring) {
        var rg = body.ring;
        rows.push(["고리 반지름", "토성의 " + rg.innerR + " ~ " + rg.outerR + "배 (" +
                   fmt(body.radiusKm * rg.innerR, 0) + " ~ " + fmt(body.radiusKm * rg.outerR, 0) + " km)"]);
        rows.push(["고리 회전 주기", rg.rotationDays + " 일"]);
    }
    if (body.material) {
        var m = body.material;
        rows.push(["재질 (ka/kd/ks/α)", m.ka + " / " + m.kd + " / " + m.ks + " / " + m.shininess]);
    }
    if (body.children.length > 0) {
        rows.push(["위성", body.children.map(function (c) { return c.name; }).join(", ")]);
    }

    document.getElementById("infoName").textContent = body.name;
    document.getElementById("infoTable").innerHTML = rows.map(function (r) {
        return "<tr><td>" + r[0] + "</td><td>" + r[1] + "</td></tr>";
    }).join("");
    panel.style.display = "block";
}

// ---------------------------------------------------------------------
// 화면 표시 (매 프레임 solar.js의 render()에서 호출)
//  DOM 갱신은 글자가 바뀔 때만 쓴다.
// ---------------------------------------------------------------------
var hudElapsed = null, lastElapsedText = "";

function updateHud()
{
    if (!hudElapsed) hudElapsed = document.getElementById("elapsed");   // DOM 요소는 한 번만 찾기

    // ---- 경과 일수 ----
    var text = fmt(simDays, 1) + "일";
    if (text !== lastElapsedText) {
        hudElapsed.textContent = text;
        lastElapsedText = text;
    }

    // ---- 선택한 천체의 공전 횟수 (= simDays / 공전주기) ----
    if (selectedBody && selectedBody.orbitDays) {
        var el = document.getElementById("infoOrbitCount");
        if (el) {
            var countText = fmt(simDays / selectedBody.orbitDays, 2) + " 회";
            if (el.textContent !== countText) el.textContent = countText;
        }
    }
}
