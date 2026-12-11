/**
 * UrbanFlow 3D — Interactive 3D Municipal Water Supply Digital Twin
 * Renders an urban residential neighborhood supplied by the Government Water Board:
 * - Municipal Water Pumping Station with spinning 12V DC pump flywheel & ESP32 Wi-Fi box
 * - 6 Individual Residential Houses (House #101 - #106) with dedicated service taps & supply beacons
 * - Urban asphalt streets, streetlights, parked municipal repair van & cars, and Elevated Water Tower
 * - Per-segment isolation valves (V-101..V-106) & glowing cyan alternate bypasses (BYP-101..BYP-106)
 * - Zero leak/flow/ripple animation on closed/bypassed pipes.
 */

(function (global) {
  'use strict';

  const CAMERA_PRESETS = {
    overview: { pos: [0, 15.5, 19.5], target: [0, 0.4, 0] },
    pumphouse: { pos: [-11.5, 6.2, -1.2], target: [-13.6, 1.1, -7.0] },
    tower: { pos: [3.5, 8.0, 14.5], target: [0, 1.8, 7.5] },
    zoneA: { pos: [-6.5, 9.2, 4.5], target: [-4.5, 0.5, -6.5] },
    zoneB: { pos: [0.5, 9.5, 10.5], target: [0, 0.5, -1.5] },
    zoneC: { pos: [0, 9.0, 15.2], target: [0, 0.5, 4.8] }
  };

  function statusColorHex(status) {
    if (status === 'critical') return 0xef4444;
    if (status === 'watch') return 0xf59e0b;
    if (status === 'bypass' || status === 'isolated') return 0x64748b;
    return 0x22c55e;
  }

  class PipelineScene3D {
    constructor(containerEl, labelsOverlayEl, modeBadgeEl, onSelectSegment) {
      this.container = containerEl;
      this.labelsOverlay = labelsOverlayEl;
      this.modeBadge = modeBadgeEl;
      this.onSelectSegment = onSelectSegment;

      this.selectedSegId = 'SEG-03';
      this.snapshotsById = {};
      this.motorState = { on: true, autoTripped: false, rpmFactor: 1, rpm: 2800, trippedBy: null };
      this.anyDispatched = false;
      this.labelEls = {};
      this.houseBeacons = {};
      this.motorLabelEl = null;
      this.towerLabelEl = null;
      this.clockTime = 0;

      this.camTransition = null;
      this.pumpFlywheel = null;
      this.pumpBeacon = null;
      this.vanBeacon = null;
      this.isWebGL = false;

      if (typeof global.THREE !== 'undefined' && this._checkWebGL()) {
        try {
          this._initThree();
          this.isWebGL = true;
          if (this.modeBadge) this.modeBadge.textContent = 'WebGL 3D City';
        } catch (err) {
          this._initFallbackCanvas();
        }
      } else {
        this._initFallbackCanvas();
      }

      this._createHudLabels();
      this._bindResize();
      this._animate();
    }

    _checkWebGL() {
      try {
        const canvas = document.createElement('canvas');
        return !!(window.WebGLRenderingContext && (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')));
      } catch (e) {
        return false;
      }
    }

    _createHudLabels() {
      this.labelsOverlay.innerHTML = '';
      global.HydroSim.SEGMENTS.forEach((seg) => {
        const el = document.createElement('div');
        el.className = 'pipe-label-3d normal';
        el.innerHTML = `<span class="mono"><strong>${seg.houseId}</strong></span> <span class="lbl-score mono">0%</span>`;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.onSelectSegment) this.onSelectSegment(seg.id);
        });
        this.labelsOverlay.appendChild(el);
        this.labelEls[seg.id] = el;
      });

      this.motorLabelEl = document.createElement('div');
      this.motorLabelEl.className = 'motor-hud-3d running';
      this.motorLabelEl.innerHTML = `
        <div class="motor-hud-head"><span class="dot normal"></span><strong>12V DC MOTOR</strong> <span class="motor-hud-state mono">RUNNING</span></div>
        <div class="motor-hud-grid mono"><span>12.0V</span><span>2.40A</span><span>28.8W</span><span>2800 RPM</span></div>
        <div class="motor-hud-sub mono">ESP32 Relay: CLOSED · PWM 100%</div>
      `;
      this.motorLabelEl.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setCameraPreset('pumphouse');
      });
      this.labelsOverlay.appendChild(this.motorLabelEl);

      this.towerLabelEl = document.createElement('div');
      this.towerLabelEl.className = 'facility-label-3d farm';
      this.towerLabelEl.innerHTML = `<span class="mono">GOV WATER TOWER</span>`;
      this.towerLabelEl.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setCameraPreset('tower');
      });
      this.labelsOverlay.appendChild(this.towerLabelEl);
    }

    _initThree() {
      const THREE = global.THREE;
      const w = this.container.clientWidth || 800;
      const h = this.container.clientHeight || 400;

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x060c17);
      this.scene.fog = new THREE.FogExp2(0x060c17, 0.014);

      this.camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 140);
      this.camera.position.set(...CAMERA_PRESETS.overview.pos);

      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      this.renderer.setSize(w, h);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.shadowMap.enabled = true;
      this.container.insertBefore(this.renderer.domElement, this.labelsOverlay);

      this.controls = new THREE.OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.07;
      this.controls.maxPolarAngle = Math.PI * 0.46;
      this.controls.minDistance = 5;
      this.controls.maxDistance = 38;
      this.controls.target.set(...CAMERA_PRESETS.overview.target);

      const ambient = new THREE.AmbientLight(0xbae6fd, 0.6);
      this.scene.add(ambient);

      const cityLight = new THREE.DirectionalLight(0xf8fafc, 0.95);
      cityLight.position.set(14, 22, 12);
      cityLight.castShadow = true;
      this.scene.add(cityLight);

      const towerLight = new THREE.PointLight(0x38bdf8, 0.85, 22);
      towerLight.position.set(0, 5.2, 7.5);
      this.scene.add(towerLight);

      const grid = new THREE.GridHelper(38, 38, 0x1e3a5f, 0x0f1f36);
      grid.position.y = 0;
      this.scene.add(grid);

      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(38, 28),
        new THREE.MeshStandardMaterial({ color: 0x091322, roughness: 0.95, metalness: 0.05 })
      );
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = -0.03;
      this.scene.add(ground);

      this._buildUrbanStreetsAndProps(THREE);
      this._buildIndividualHouses(THREE);
      this._buildMunicipalPumpStation(THREE);
      this._buildJunctionsAndWaterTower(THREE);

      this.pipeObjects = {};
      this.clickableMeshes = [];

      global.HydroSim.SEGMENTS.forEach((seg) => {
        this._buildPipeSegment(THREE, seg);
      });

      this.raycaster = new THREE.Raycaster();
      this.pointer = new THREE.Vector2();
      let pointerDownPos = { x: 0, y: 0 };

      this.renderer.domElement.addEventListener('pointerdown', (e) => {
        pointerDownPos = { x: e.clientX, y: e.clientY };
      });
      this.renderer.domElement.addEventListener('pointerup', (e) => {
        const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
        if (dist > 6) return;
        const rect = this.renderer.domElement.getBoundingClientRect();
        this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        this.raycaster.setFromCamera(this.pointer, this.camera);
        const hits = this.raycaster.intersectObjects(this.clickableMeshes, false);
        if (hits.length > 0 && hits[0].object.userData.segId) {
          if (this.onSelectSegment) this.onSelectSegment(hits[0].object.userData.segId);
        }
      });
    }

    _buildUrbanStreetsAndProps(THREE) {
      const roadMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85 });
      const stripeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.5 });

      // Main East-West Avenue (North & Central)
      const roadN = new THREE.Mesh(new THREE.BoxGeometry(28, 0.04, 2.6), roadMat);
      roadN.position.set(-1.5, 0.01, -7.0);
      this.scene.add(roadN);

      const roadS = new THREE.Mesh(new THREE.BoxGeometry(24, 0.04, 2.4), roadMat);
      roadS.position.set(0, 0.01, 4.5);
      this.scene.add(roadS);

      // North-South Avenues
      const roadW = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.04, 16), roadMat);
      roadW.position.set(-5.2, 0.01, -1.5);
      this.scene.add(roadW);

      const roadE = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.04, 16), roadMat);
      roadE.position.set(5.6, 0.01, -1.5);
      this.scene.add(roadE);

      // Center road dashed lane markings
      for (let x = -12; x <= 10; x += 2.2) {
        const dash = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.01, 0.12), stripeMat);
        dash.position.set(x, 0.035, -7.0);
        this.scene.add(dash);
      }

      // Streetlights along avenues
      const poleMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.6 });
      const lampMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
      [[-10, -8.5], [-1, -8.5], [7, -8.2], [-7.5, 3.0], [7.5, 3.0]].forEach(([lx, lz]) => {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.8, 6), poleMat);
        pole.position.set(lx, 0.9, lz);
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), lampMat);
        lamp.position.set(lx, 1.82, lz);
        this.scene.add(pole);
        this.scene.add(lamp);
      });

      // Municipal Repair Van parked near Pump Station
      const van = new THREE.Group();
      van.position.set(-10.8, 0.04, -4.4);
      van.rotation.y = 0.2;
      const vanBody = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.72, 0.76),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 })
      );
      vanBody.position.y = 0.48;
      van.add(vanBody);
      const vanStripe = new THREE.Mesh(
        new THREE.BoxGeometry(1.52, 0.16, 0.78),
        new THREE.MeshStandardMaterial({ color: 0x0284c7 })
      );
      vanStripe.position.y = 0.42;
      van.add(vanStripe);
      const tireMat = new THREE.MeshStandardMaterial({ color: 0x0f172a });
      [[-0.45, 0.36], [0.45, 0.36], [-0.45, -0.36], [0.45, -0.36]].forEach(([wx, wz]) => {
        const w = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.12, 10), tireMat);
        w.rotation.x = Math.PI / 2;
        w.position.set(wx, 0.18, wz);
        van.add(w);
      });
      this.vanBeacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.1, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x334155 })
      );
      this.vanBeacon.position.set(0.25, 0.92, 0);
      van.add(this.vanBeacon);
      this.scene.add(van);

      // Urban Trees
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x78350f });
      const leafMat = new THREE.MeshStandardMaterial({ color: 0x15803d });
      [[-12.2, 5.5], [11.5, 4.2], [11.5, -5.8], [-1.8, -10.8]].forEach(([tx, tz]) => {
        const t = new THREE.Group();
        t.position.set(tx, 0, tz);
        const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.13, 0.7, 6), trunkMat);
        tr.position.y = 0.35;
        const can = new THREE.Mesh(new THREE.DodecahedronGeometry(0.55, 0), leafMat);
        can.position.y = 1.0;
        t.add(tr);
        t.add(can);
        this.scene.add(t);
      });
    }

    /**
     * Build 6 Individual Urban Residential Houses (House #101 .. #106),
     * each wired directly to its segment midpoint via a house service tap pipe.
     */
    _buildIndividualHouses(THREE) {
      const palette = [0xe2e8f0, 0xfde68a, 0xcbd5e1, 0xfecdd3, 0xd1fae5, 0xe0e7ff];
      const roofPalette = [0x991b1b, 0x1e40af, 0x0f766e, 0x7c2d12, 0x4338ca, 0x334155];

      global.HydroSim.SEGMENTS.forEach((seg, idx) => {
        const [hx, hy, hz] = seg.housePos;
        const house = new THREE.Group();
        house.position.set(hx, hy, hz);

        // Yard pad
        const pad = new THREE.Mesh(
          new THREE.BoxGeometry(2.6, 0.08, 2.4),
          new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.9 })
        );
        pad.position.y = 0.04;
        house.add(pad);

        // House walls
        const walls = new THREE.Mesh(
          new THREE.BoxGeometry(1.9, 1.35, 1.65),
          new THREE.MeshStandardMaterial({ color: palette[idx % palette.length], roughness: 0.65 })
        );
        walls.position.y = 0.75;
        house.add(walls);

        // Pitched roof
        const roof = new THREE.Mesh(
          new THREE.ConeGeometry(1.55, 0.85, 4),
          new THREE.MeshStandardMaterial({ color: roofPalette[idx % roofPalette.length], roughness: 0.55 })
        );
        roof.rotation.y = Math.PI / 4;
        roof.position.y = 1.85;
        house.add(roof);

        // Glowing windows
        const winMat = new THREE.MeshStandardMaterial({
          color: 0xfef08a,
          emissive: 0xf59e0b,
          emissiveIntensity: 0.75
        });
        [-0.45, 0.45].forEach((wx) => {
          const w1 = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.36), winMat);
          w1.position.set(wx, 0.85, 0.84);
          house.add(w1);
          const w2 = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.36), winMat);
          w2.position.set(wx, 0.85, -0.84);
          w2.rotation.y = Math.PI;
          house.add(w2);
        });

        // Roof Water Supply Status Beacon
        const beacon = new THREE.Mesh(
          new THREE.SphereGeometry(0.16, 12, 12),
          new THREE.MeshBasicMaterial({ color: 0x22c55e })
        );
        beacon.position.y = 2.4;
        house.add(beacon);
        this.houseBeacons[seg.id] = beacon;

        this.scene.add(house);

        // Service tap pipe connecting segment midpoint to the house
        const mid = new THREE.Vector3(...seg.start).add(new THREE.Vector3(...seg.end)).multiplyScalar(0.5);
        const tapEnd = new THREE.Vector3(hx, 0.35, hz);
        const dir = new THREE.Vector3().subVectors(tapEnd, mid);
        const len = dir.length();
        const tapMid = new THREE.Vector3().addVectors(mid, tapEnd).multiplyScalar(0.5);
        const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
        const tapMesh = new THREE.Mesh(
          new THREE.CylinderGeometry(0.09, 0.09, len, 10),
          new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.35 })
        );
        tapMesh.position.copy(tapMid);
        tapMesh.quaternion.copy(quat);
        this.scene.add(tapMesh);
      });
    }

    _buildMunicipalPumpStation(THREE) {
      const pumpGroup = new THREE.Group();
      pumpGroup.position.set(-13.6, 0, -7);
      this.pumpHousePos = new THREE.Vector3(-13.6, 3.35, -7);

      const bldg = new THREE.Mesh(
        new THREE.BoxGeometry(2.4, 1.7, 2.5),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.4, roughness: 0.5 })
      );
      bldg.position.y = 0.85;
      pumpGroup.add(bldg);

      const roofRim = new THREE.Mesh(
        new THREE.BoxGeometry(2.5, 0.14, 2.6),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee })
      );
      roofRim.position.y = 1.75;
      pumpGroup.add(roofRim);

      const motorCasing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.45, 0.45, 0.75, 16),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.65, roughness: 0.3 })
      );
      motorCasing.rotation.x = Math.PI / 2;
      motorCasing.position.set(0, 0.68, 1.4);
      pumpGroup.add(motorCasing);

      const flywheelGroup = new THREE.Group();
      flywheelGroup.position.set(0, 0.68, 1.84);
      const wheelRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.42, 0.065, 10, 20),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.45 })
      );
      flywheelGroup.add(wheelRing);

      const spokeMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.6 });
      for (let i = 0; i < 4; i++) {
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.07, 0.06), spokeMat);
        spoke.rotation.z = (i * Math.PI) / 4;
        flywheelGroup.add(spoke);
      }
      pumpGroup.add(flywheelGroup);
      this.pumpFlywheel = flywheelGroup;

      const espBox = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 0.52, 0.16),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.5 })
      );
      espBox.position.set(1.25, 0.9, 0.35);
      pumpGroup.add(espBox);

      const espWifiLed = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
      );
      espWifiLed.position.set(1.35, 1.05, 0.35);
      pumpGroup.add(espWifiLed);

      this.pumpBeacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 14, 14),
        new THREE.MeshBasicMaterial({ color: 0x22c55e })
      );
      this.pumpBeacon.position.set(0, 2.25, 0);
      pumpGroup.add(this.pumpBeacon);

      this.scene.add(pumpGroup);
    }

    _buildJunctionsAndWaterTower(THREE) {
      const junctions = [
        [-4, 0.55, -7],
        [5, 0.55, -6],
        [6, 0.55, 2],
        [-6, 0.55, 2]
      ];
      const jMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.55, roughness: 0.4 });
      const capMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.5 });

      junctions.forEach(([x, y, z]) => {
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.55, 0.95, 18), jMat);
        cyl.position.set(x, 0.48, z);
        this.scene.add(cyl);

        const valveWheel = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.055, 10, 18), capMat);
        valveWheel.rotation.x = Math.PI / 2;
        valveWheel.position.set(x, 1.0, z);
        this.scene.add(valveWheel);
      });

      // Elevated Municipal Water Tower at (0, 0, 7.5)
      const tower = new THREE.Group();
      tower.position.set(0, 0, 7.5);
      this.towerPos = new THREE.Vector3(0, 4.6, 7.5);

      const legMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.6 });
      [[1.1, 1.1], [-1.1, 1.1], [1.1, -1.1], [-1.1, -1.1]].forEach(([lx, lz]) => {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 2.5, 8), legMat);
        leg.position.set(lx, 1.25, lz);
        tower.add(leg);
      });

      const riser = new THREE.Mesh(
        new THREE.CylinderGeometry(0.32, 0.32, 2.4, 14),
        new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x0ea5e9, emissiveIntensity: 0.3 })
      );
      riser.position.y = 1.2;
      tower.add(riser);

      const tank = new THREE.Mesh(
        new THREE.CylinderGeometry(1.75, 1.65, 1.45, 24),
        new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x0369a1, emissiveIntensity: 0.4, metalness: 0.35 })
      );
      tank.position.y = 2.95;
      tower.add(tank);

      const dome = new THREE.Mesh(
        new THREE.ConeGeometry(1.85, 0.8, 24),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.4 })
      );
      dome.position.y = 4.05;
      tower.add(dome);

      this.scene.add(tower);
    }

    _buildPipeSegment(THREE, seg) {
      const startVec = new THREE.Vector3(...seg.start);
      const endVec = new THREE.Vector3(...seg.end);
      const dir = new THREE.Vector3().subVectors(endVec, startVec);
      const length = dir.length();
      const mid = new THREE.Vector3().addVectors(startVec, endVec).multiplyScalar(0.5);
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());

      const pipeMat = new THREE.MeshStandardMaterial({
        color: 0x22c55e,
        emissive: 0x14532d,
        emissiveIntensity: 0.45,
        metalness: 0.4,
        roughness: 0.3,
        transparent: true,
        opacity: 0.76
      });
      const pipeMesh = new THREE.Mesh(new THREE.CylinderGeometry(seg.radius, seg.radius, length, 24, 1, false), pipeMat);
      pipeMesh.position.copy(mid);
      pipeMesh.quaternion.copy(quat);
      pipeMesh.userData.segId = seg.id;
      this.scene.add(pipeMesh);
      this.clickableMeshes.push(pipeMesh);

      const selectRing = new THREE.Mesh(
        new THREE.TorusGeometry(seg.radius + 0.14, 0.045, 10, 24),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0 })
      );
      selectRing.position.copy(mid);
      selectRing.quaternion.copy(quat);
      selectRing.rotateX(Math.PI / 2);
      this.scene.add(selectRing);

      // MPU6050 Accelerometer Module
      const sensorMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.16, 0.24),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, emissive: 0x22c55e, emissiveIntensity: 0.6 })
      );
      sensorMesh.position.set(mid.x, mid.y + seg.radius + 0.09, mid.z);
      this.scene.add(sensorMesh);

      // YF-S201 Flow Collars
      const yfMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x0369a1, emissiveIntensity: 0.35, metalness: 0.4 });
      [0.14, 0.86].forEach((frac) => {
        const collarPos = new THREE.Vector3().lerpVectors(startVec, endVec, frac);
        const collar = new THREE.Mesh(new THREE.CylinderGeometry(seg.radius + 0.07, seg.radius + 0.07, 0.24, 16), yfMat);
        collar.position.copy(collarPos);
        collar.quaternion.copy(quat);
        this.scene.add(collar);
      });

      // MPX5010DP Differential Pressure Pod
      const mpxPod = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.14, 0.22),
        new THREE.MeshStandardMaterial({ color: 0x0f766e, emissive: 0x14b8a6, emissiveIntensity: 0.4 })
      );
      mpxPod.position.set(mid.x + 0.36, mid.y + 0.22, mid.z + 0.36);
      this.scene.add(mpxPod);

      // House Isolation Valve (V-10X)
      const valveGroup = new THREE.Group();
      const valvePos = new THREE.Vector3().lerpVectors(startVec, endVec, 0.27);
      valveGroup.position.set(valvePos.x, valvePos.y + seg.radius + 0.16, valvePos.z);

      const valveStem = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.06, 0.26, 8),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.6 })
      );
      valveGroup.add(valveStem);

      const valveWheelMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x16a34a, emissiveIntensity: 0.65, metalness: 0.4 });
      const valveWheel = new THREE.Group();
      valveWheel.position.y = 0.14;
      const wheelTorus = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.045, 8, 18), valveWheelMat);
      wheelTorus.rotation.x = Math.PI / 2;
      valveWheel.add(wheelTorus);
      const wheelBar = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.05), valveWheelMat);
      valveWheel.add(wheelBar);
      valveGroup.add(valveWheel);
      this.scene.add(valveGroup);

      // Alternate Bypass Pipeline (BYP-10X)
      const off = new THREE.Vector3(...(seg.bypassOffset || [0, 0, 1.3]));
      const c1 = startVec.clone().lerp(endVec, 0.08).add(off);
      const c2 = startVec.clone().lerp(endVec, 0.92).add(off);
      const bypassPts = [startVec.clone(), c1, c2, endVec.clone()];
      const bypassMat = new THREE.MeshStandardMaterial({
        color: 0x06b6d4,
        emissive: 0x0891b2,
        emissiveIntensity: 0.35,
        transparent: true,
        opacity: 0.15,
        roughness: 0.3
      });
      for (let i = 0; i < 3; i++) {
        const a = bypassPts[i];
        const b = bypassPts[i + 1];
        const segDir = new THREE.Vector3().subVectors(b, a);
        const segLen = segDir.length();
        const segMid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
        const segQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), segDir.clone().normalize());
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, segLen, 12), bypassMat);
        leg.position.copy(segMid);
        leg.quaternion.copy(segQuat);
        this.scene.add(leg);
      }
      [c1, c2].forEach((corner) => {
        const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 10), bypassMat);
        elbow.position.copy(corner);
        this.scene.add(elbow);
      });

      const bypassFlowParticles = [];
      const bpGeo = new THREE.SphereGeometry(0.08, 8, 8);
      for (let i = 0; i < 8; i++) {
        const bp = new THREE.Mesh(bpGeo, new THREE.MeshBasicMaterial({ color: 0x22d3ee }));
        bp.visible = false;
        this.scene.add(bp);
        bypassFlowParticles.push({ mesh: bp, phase: i / 8 });
      }

      const acousticRing = new THREE.Mesh(
        new THREE.RingGeometry(0.25, 0.36, 32),
        new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide, transparent: true, opacity: 0.35 })
      );
      acousticRing.rotation.x = -Math.PI / 2;
      acousticRing.position.set(mid.x, 0.04, mid.z);
      this.scene.add(acousticRing);

      const flowParticles = [];
      const fpGeo = new THREE.SphereGeometry(seg.radius * 0.34, 8, 8);
      for (let i = 0; i < 10; i++) {
        const fp = new THREE.Mesh(fpGeo, new THREE.MeshBasicMaterial({ color: 0x7dd3fc }));
        this.scene.add(fp);
        flowParticles.push({ mesh: fp, phase: i / 10 });
      }

      const leakDroplets = [];
      const dropGeo = new THREE.SphereGeometry(0.065, 6, 6);
      for (let i = 0; i < 36; i++) {
        const drop = new THREE.Mesh(dropGeo, new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0 }));
        drop.visible = false;
        this.scene.add(drop);
        leakDroplets.push({ mesh: drop, vx: 0, vy: 0, vz: 0, age: Math.random() * 1.2, life: 1.0 });
      }

      const puddle = new THREE.Mesh(
        new THREE.CircleGeometry(1.0, 28),
        new THREE.MeshBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0 })
      );
      puddle.rotation.x = -Math.PI / 2;
      puddle.position.set(mid.x, 0.03, mid.z);
      this.scene.add(puddle);

      this.pipeObjects[seg.id] = {
        seg,
        startVec,
        endVec,
        mid,
        pipeMesh,
        pipeMat,
        selectRing,
        sensorMesh,
        valveWheel,
        valveWheelMat,
        bypassPts,
        bypassMat,
        bypassFlowParticles,
        acousticRing,
        flowParticles,
        leakDroplets,
        puddle
      };
    }

    _initFallbackCanvas() {
      if (this.modeBadge) this.modeBadge.textContent = '2.5D City Canvas';
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d');
      this.container.insertBefore(this.canvas, this.labelsOverlay);
      this.yaw = -0.65;
      this.pitch = 0.58;
      this.zoom = 1.0;

      let dragging = false;
      let lastX = 0;
      let lastY = 0;
      this.canvas.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
      window.addEventListener('pointerup', () => { dragging = false; });
      window.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        this.yaw += (e.clientX - lastX) * 0.008;
        this.pitch = Math.max(0.2, Math.min(1.25, this.pitch + (e.clientY - lastY) * 0.006));
        lastX = e.clientX;
        lastY = e.clientY;
      });
    }

    _projectFallback(x, y, z, w, h) {
      const cosY = Math.cos(this.yaw);
      const sinY = Math.sin(this.yaw);
      const rx = x * cosY - z * sinY;
      const rz = x * sinY + z * cosY;
      const cosP = Math.cos(this.pitch);
      const sinP = Math.sin(this.pitch);
      const ry = y * cosP - rz * sinP;
      const depth = y * sinP + rz * cosP + 32;
      const scale = (540 * this.zoom) / Math.max(8, depth);
      return { sx: w / 2 + rx * scale, sy: h / 2 - ry * scale, scale };
    }

    setCameraPreset(presetKey) {
      const preset = CAMERA_PRESETS[presetKey] || CAMERA_PRESETS.overview;
      if (this.isWebGL) {
        const THREE = global.THREE;
        this.camTransition = {
          startPos: this.camera.position.clone(),
          endPos: new THREE.Vector3(...preset.pos),
          startTarget: this.controls.target.clone(),
          endTarget: new THREE.Vector3(...preset.target),
          progress: 0
        };
      } else {
        this.yaw = presetKey === 'overview' ? -0.65 : -0.45;
        this.zoom = presetKey === 'overview' ? 1.0 : 1.3;
      }
    }

    setSelectedSegment(segId) {
      this.selectedSegId = segId;
    }

    updateSnapshots(snapshots, motorState) {
      let dispatchedAny = false;
      snapshots.forEach((snap) => {
        this.snapshotsById[snap.seg.id] = snap;
        if (snap.dispatched) dispatchedAny = true;
      });
      if (motorState) this.motorState = motorState;
      this.anyDispatched = dispatchedAny;
    }

    _bindResize() {
      const resize = () => {
        const w = this.container.clientWidth || 800;
        const h = this.container.clientHeight || 400;
        if (this.isWebGL && this.renderer) {
          this.camera.aspect = w / h;
          this.camera.updateProjectionMatrix();
          this.renderer.setSize(w, h);
        } else if (this.canvas) {
          const dpr = window.devicePixelRatio || 1;
          this.canvas.width = w * dpr;
          this.canvas.height = h * dpr;
          this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
      };
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(() => requestAnimationFrame(resize)).observe(this.container);
      } else {
        window.addEventListener('resize', resize);
      }
      resize();
    }

    _animate() {
      let lastTime = performance.now();
      const loop = (now) => {
        const dt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;
        this.clockTime += dt;

        if (this.isWebGL) {
          this._tickThree(dt);
          this.renderer.render(this.scene, this.camera);
        } else {
          this._tickFallback(dt);
        }

        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }

    _tickThree(dt) {
      const THREE = global.THREE;
      if (this.camTransition) {
        this.camTransition.progress = Math.min(1, this.camTransition.progress + dt * 2.6);
        const t = 1 - Math.pow(1 - this.camTransition.progress, 3);
        this.camera.position.lerpVectors(this.camTransition.startPos, this.camTransition.endPos, t);
        this.controls.target.lerpVectors(this.camTransition.startTarget, this.camTransition.endTarget, t);
        if (this.camTransition.progress >= 1) this.camTransition = null;
      }
      this.controls.update();

      const w = this.container.clientWidth || 800;
      const h = this.container.clientHeight || 400;
      const rpmFactor = this.motorState ? this.motorState.rpmFactor : 1;
      const motorOn = this.motorState ? this.motorState.on : true;

      if (this.pumpFlywheel) {
        this.pumpFlywheel.rotation.z -= dt * 11.0 * rpmFactor;
      }
      if (this.pumpBeacon) {
        if (!motorOn) {
          const strobe = Math.sin(this.clockTime * 10) > 0;
          this.pumpBeacon.material.color.setHex(strobe ? 0xef4444 : 0x7f1d1d);
        } else {
          this.pumpBeacon.material.color.setHex(0x22c55e);
        }
      }
      if (this.vanBeacon) {
        if (this.anyDispatched) {
          const flash = Math.sin(this.clockTime * 9) > 0;
          this.vanBeacon.material.color.setHex(flash ? 0xfbbf24 : 0x78350f);
        } else {
          this.vanBeacon.material.color.setHex(0x334155);
        }
      }

      Object.values(this.pipeObjects).forEach((obj) => {
        const snap = this.snapshotsById[obj.seg.id];
        const status = snap ? snap.status : 'normal';
        const score = snap ? snap.scoreBreakdown.total : 0;
        const valveOpen = snap ? snap.valveOpen : true;
        const bypassActive = snap ? snap.bypassActive : false;
        const vibRise = snap ? (snap.deltas.vibrationRiseG || 0) * 38 : 0;
        const flowOut = snap ? snap.sma.flowOut : obj.seg.baseFlow;
        const faultSeverity = snap ? snap.raw.faultSeverity : 0;

        // House Supply Beacon color
        const hBeacon = this.houseBeacons[obj.seg.id];
        if (hBeacon) {
          if (!valveOpen) hBeacon.material.color.setHex(0x06b6d4); // Isolated house
          else if (!motorOn) hBeacon.material.color.setHex(0xef4444);
          else if (status === 'watch') hBeacon.material.color.setHex(0xf59e0b);
          else if (status === 'critical') hBeacon.material.color.setHex(0xef4444);
          else hBeacon.material.color.setHex(0x22c55e);
        }

        if (obj.valveWheel && obj.valveWheelMat) {
          const targetRotY = valveOpen ? 0 : Math.PI / 2;
          obj.valveWheel.rotation.y += (targetRotY - obj.valveWheel.rotation.y) * 0.2;
          const vCol = valveOpen ? 0x22c55e : 0xf59e0b;
          obj.valveWheelMat.color.setHex(vCol);
          obj.valveWheelMat.emissive.setHex(vCol);
        }

        if (obj.bypassMat && obj.bypassFlowParticles) {
          obj.bypassMat.opacity = bypassActive ? 0.90 : 0.14;
          obj.bypassMat.emissiveIntensity = bypassActive ? (motorOn ? 0.85 : 0.3) : 0.15;
          const bpSpeed = (bypassActive && motorOn) ? 0.45 * Math.max(0.35, rpmFactor) : 0;
          obj.bypassFlowParticles.forEach((bp) => {
            if (!bypassActive || bpSpeed <= 0.01) {
              bp.mesh.visible = false;
              return;
            }
            bp.mesh.visible = true;
            bp.phase = (bp.phase + dt * bpSpeed) % 1;
            const p = bp.phase;
            if (p < 0.15) bp.mesh.position.lerpVectors(obj.bypassPts[0], obj.bypassPts[1], p / 0.15);
            else if (p < 0.85) bp.mesh.position.lerpVectors(obj.bypassPts[1], obj.bypassPts[2], (p - 0.15) / 0.70);
            else bp.mesh.position.lerpVectors(obj.bypassPts[2], obj.bypassPts[3], (p - 0.85) / 0.15);
          });
        }

        const targetColor = new THREE.Color(statusColorHex(status));
        obj.pipeMat.color.lerp(targetColor, 0.14);
        obj.pipeMat.emissive.lerp(targetColor, 0.14);
        obj.pipeMat.opacity = valveOpen ? 0.76 : 0.36;
        const pulse = status === 'critical' ? 0.55 + Math.sin(this.clockTime * 7) * 0.35 : status === 'watch' ? 0.45 + Math.sin(this.clockTime * 3.5) * 0.2 : 0.32;
        obj.pipeMat.emissiveIntensity = (!valveOpen || (!motorOn && status !== 'critical')) ? 0.15 : pulse;

        const isSelected = obj.seg.id === this.selectedSegId;
        obj.selectRing.material.opacity = isSelected ? 0.95 : 0;
        if (isSelected) {
          const s = 1 + Math.sin(this.clockTime * 4) * 0.08;
          obj.selectRing.scale.set(s, s, 1);
        }

        obj.sensorMesh.material.emissive.copy(targetColor);
        const ringSpeed = 0.9 + Math.min(3.0, vibRise * 0.08);
        const ringPhase = (this.clockTime * ringSpeed) % 1;
        const maxScale = 1.2 + Math.min(3.5, vibRise * 0.12);
        const rScale = 0.6 + ringPhase * maxScale;
        obj.acousticRing.scale.set(rScale, rScale, 1);
        obj.acousticRing.material.color.copy(targetColor);
        obj.acousticRing.material.opacity = !valveOpen
          ? 0
          : (motorOn
            ? (1 - ringPhase) * (status === 'normal' ? 0.22 : 0.72)
            : (1 - ringPhase) * 0.08);

        const speed = valveOpen ? (flowOut / 26) * 0.65 : 0;
        obj.flowParticles.forEach((fp) => {
          fp.phase = (fp.phase + dt * speed) % 1;
          fp.mesh.position.lerpVectors(obj.startVec, obj.endVec, fp.phase);
          fp.mesh.visible = valveOpen && speed > 0.01;
          fp.mesh.material.color.setHex(status === 'critical' ? 0xfca5a5 : 0x7dd3fc);
        });

        const isLeaking = valveOpen && (score >= 28 || faultSeverity > 0.12) && rpmFactor > 0.06;
        const intensity = Math.max(faultSeverity, score >= 30 ? (score - 20) / 80 : 0) * Math.max(0.15, rpmFactor);

        obj.puddle.material.opacity = (valveOpen && (score >= 28 || faultSeverity > 0.12)) ? Math.min(0.45, intensity * 0.48 + 0.12) : 0;
        const puddleScale = 0.5 + intensity * 2.2;
        obj.puddle.scale.set(puddleScale, puddleScale, 1);

        obj.leakDroplets.forEach((d, idx) => {
          if (!isLeaking || idx > Math.floor(intensity * obj.leakDroplets.length)) {
            d.mesh.visible = false;
            return;
          }
          d.mesh.visible = true;
          d.age += dt * (1.1 + intensity * 1.4);
          if (d.age >= d.life) {
            d.age = 0;
            d.life = 0.65 + Math.random() * 0.55;
            const spread = 0.6 + intensity * 1.9;
            d.vx = (Math.random() - 0.5) * spread;
            d.vz = (Math.random() - 0.5) * spread;
            d.vy = 1.4 + intensity * 4.8 + Math.random() * 1.4;
            d.mesh.position.set(obj.mid.x, obj.mid.y + obj.seg.radius * 0.6, obj.mid.z);
          } else {
            d.vy -= 9.5 * dt;
            d.mesh.position.x += d.vx * dt;
            d.mesh.position.y = Math.max(0.05, d.mesh.position.y + d.vy * dt);
            d.mesh.position.z += d.vz * dt;
          }
          d.mesh.material.opacity = Math.max(0, 1 - d.age / d.life) * 0.85;
        });

        const labelEl = this.labelEls[obj.seg.id];
        if (labelEl) {
          const proj = obj.mid.clone();
          proj.y += obj.seg.radius + 0.72;
          proj.project(this.camera);
          if (proj.z < 1) {
            const sx = (proj.x * 0.5 + 0.5) * w;
            const sy = (-proj.y * 0.5 + 0.5) * h;
            labelEl.style.display = 'flex';
            labelEl.style.left = `${sx}px`;
            labelEl.style.top = `${sy}px`;
            labelEl.className = `pipe-label-3d ${status}${isSelected ? ' selected' : ''}`;
            labelEl.querySelector('.lbl-score').textContent = !valveOpen
              ? (bypassActive ? 'BYPASS' : 'VAL OFF')
              : `${score}%`;
          } else {
            labelEl.style.display = 'none';
          }
        }
      });

      if (this.motorLabelEl && this.pumpHousePos) {
        const mp = this.pumpHousePos.clone().project(this.camera);
        if (mp.z < 1) {
          const rawMx = (mp.x * 0.5 + 0.5) * w;
          const rawMy = (-mp.y * 0.5 + 0.5) * h;
          const cardHalfW = (this.motorLabelEl.offsetWidth || 210) / 2;
          const cardH = this.motorLabelEl.offsetHeight || 58;
          this.motorLabelEl.style.display = 'flex';
          this.motorLabelEl.style.left = `${Math.max(cardHalfW + 10, Math.min(w - cardHalfW - 10, rawMx))}px`;
          this.motorLabelEl.style.top = `${Math.max(cardH + 10, Math.min(h - 24, rawMy))}px`;
          const m = this.motorState || { on: true, autoTripped: false, voltage: 12, current: 2.4, powerW: 28.8, rpm: 2800, pwmPercent: 100, relayState: 'CLOSED' };
          if (!m.on) {
            this.motorLabelEl.className = 'motor-hud-3d tripped';
            this.motorLabelEl.innerHTML = `
              <div class="motor-hud-head"><span class="dot critical"></span><strong>12V DC PUMP</strong> <span class="motor-hud-state mono">${m.autoTripped ? 'AUTO-OFF' : 'OFF'}</span></div>
              <div class="motor-hud-grid mono"><span>${m.voltage.toFixed(1)}V</span><span>${m.current.toFixed(2)}A</span><span>${m.powerW.toFixed(1)}W</span><span>${m.rpm} RPM</span></div>
              <div class="motor-hud-sub mono">ESP32 Relay: ${m.relayState}</div>
            `;
          } else {
            this.motorLabelEl.className = 'motor-hud-3d running';
            this.motorLabelEl.innerHTML = `
              <div class="motor-hud-head"><span class="dot normal"></span><strong>12V DC PUMP</strong> <span class="motor-hud-state mono">RUNNING</span></div>
              <div class="motor-hud-grid mono"><span>${m.voltage.toFixed(1)}V</span><span>${m.current.toFixed(2)}A</span><span>${m.powerW.toFixed(1)}W</span><span>${m.rpm} RPM</span></div>
              <div class="motor-hud-sub mono">ESP32 Relay: CLOSED · PWM ${m.pwmPercent}%</div>
            `;
          }
        } else {
          this.motorLabelEl.style.display = 'none';
        }
      }

      if (this.towerLabelEl && this.towerPos) {
        const tp = this.towerPos.clone().project(this.camera);
        if (tp.z < 1) {
          this.towerLabelEl.style.display = 'flex';
          this.towerLabelEl.style.left = `${(tp.x * 0.5 + 0.5) * w}px`;
          this.towerLabelEl.style.top = `${(-tp.y * 0.5 + 0.5) * h}px`;
        } else {
          this.towerLabelEl.style.display = 'none';
        }
      }
    }

    _tickFallback(dt) {
      const ctx = this.ctx;
      const w = this.container.clientWidth || 800;
      const h = this.container.clientHeight || 400;
      ctx.clearRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.lineWidth = 1;
      for (let gx = -14; gx <= 14; gx += 4) {
        const a = this._projectFallback(gx, 0, -10, w, h);
        const b = this._projectFallback(gx, 0, 10, w, h);
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
      }
      for (let gz = -10; gz <= 10; gz += 4) {
        const a = this._projectFallback(-14, 0, gz, w, h);
        const b = this._projectFallback(14, 0, gz, w, h);
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
      }

      global.HydroSim.SEGMENTS.forEach((seg) => {
        const snap = this.snapshotsById[seg.id];
        const status = snap ? snap.status : 'normal';
        const score = snap ? snap.scoreBreakdown.total : 0;
        const color = status === 'critical' ? '#ef4444' : status === 'watch' ? '#f59e0b' : status === 'bypass' ? '#06b6d4' : '#22c55e';
        const p1 = this._projectFallback(...seg.start, w, h);
        const p2 = this._projectFallback(...seg.end, w, h);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(8, seg.radius * 34);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p1.sx, p1.sy);
        ctx.lineTo(p2.sx, p2.sy);
        ctx.stroke();
        const labelEl = this.labelEls[seg.id];
        if (labelEl) {
          labelEl.style.display = 'flex';
          labelEl.style.left = `${(p1.sx + p2.sx) / 2}px`;
          labelEl.style.top = `${(p1.sy + p2.sy) / 2 - 18}px`;
          labelEl.className = `pipe-label-3d ${status}${seg.id === this.selectedSegId ? ' selected' : ''}`;
          labelEl.querySelector('.lbl-score').textContent = snap && !snap.valveOpen ? (snap.bypassActive ? 'BYPASS' : 'VAL OFF') : `${score}%`;
        }
      });
    }
  }

  global.HydroScene3D = {
    PipelineScene3D
  };
})(window);
