/**
 * AgriFlow 3D — Interactive 3D Smart Farm Irrigation Digital Twin
 * Renders a dynamic agricultural farmstead:
 * - Dynamic Farmhouse Homestead: glowing windows, porch alarm light, solar roof, rising chimney smoke,
 *   spinning farm windmill, and dispatch tractor/truck beacon.
 * - Dynamic Borewell Pump House: exposed spinning motor flywheel/impeller & beacon synced to motor RPM
 *   (automatically coasts to a halt on Sudden Burst Auto-Shutoff).
 * - Zone A Row Crops, Zone B Glowing Greenhouse & Center-Pivot Sprinkler Mist, Zone C Orchard & Holding Pond.
 */

(function (global) {
  'use strict';

  const CAMERA_PRESETS = {
    overview: { pos: [0, 15.5, 19.5], target: [0, 0.4, 0] },
    zoneA: { pos: [-7.0, 9.2, 4.5], target: [-4.5, 0.5, -6.5] },
    zoneB: { pos: [0.5, 9.5, 10.5], target: [0, 0.5, -1.5] },
    zoneC: { pos: [0, 9.0, 15.2], target: [0, 0.5, 4.8] },
    farmhouse: { pos: [14.5, 6.8, -1.5], target: [9.8, 1.3, -8.0] },
    pumphouse: { pos: [-11.5, 6.2, -1.2], target: [-13.6, 1.1, -7.0] }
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
      this.motorState = { on: true, autoTripped: false, rpmFactor: 1, rpm: 1450, trippedBy: null };
      this.anyDispatched = false;
      this.labelEls = {};
      this.motorLabelEl = null;
      this.farmLabelEl = null;
      this.clockTime = 0;

      this.camTransition = null;
      this.pivotArm = null;
      this.pivotDrops = [];
      this.pumpFlywheel = null;
      this.pumpBeacon = null;
      this.windmillBlades = null;
      this.smokePuffs = [];
      this.farmWindows = [];
      this.farmAlertLight = null;
      this.tractorBeacon = null;
      this.isWebGL = false;

      if (typeof global.THREE !== 'undefined' && this._checkWebGL()) {
        try {
          this._initThree();
          this.isWebGL = true;
          if (this.modeBadge) this.modeBadge.textContent = 'WebGL 3D Farm';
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
        el.innerHTML = `<span class="mono"><strong>${seg.id}</strong></span> <span class="lbl-score mono">0%</span>`;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.onSelectSegment) this.onSelectSegment(seg.id);
        });
        this.labelsOverlay.appendChild(el);
        this.labelEls[seg.id] = el;
      });

      // Pump House 3D Motor Real-Time Data HUD Card
      this.motorLabelEl = document.createElement('div');
      this.motorLabelEl.className = 'motor-hud-3d running';
      this.motorLabelEl.innerHTML = `
        <div class="motor-hud-head"><span class="dot normal"></span><strong>12V DC MOTOR</strong> <span class="motor-hud-state mono">ON</span></div>
        <div class="motor-hud-grid mono">
          <span>12.0V</span><span>2.40A</span><span>28.8W</span><span>2800 RPM</span>
        </div>
        <div class="motor-hud-sub mono">ESP32 Relay: CLOSED · PWM 100%</div>
      `;
      this.motorLabelEl.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setCameraPreset('pumphouse');
      });
      this.labelsOverlay.appendChild(this.motorLabelEl);

      // Farmhouse HUD badge
      this.farmLabelEl = document.createElement('div');
      this.farmLabelEl.className = 'facility-label-3d farm';
      this.farmLabelEl.innerHTML = `<span class="mono">FARMHOUSE HQ</span>`;
      this.farmLabelEl.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setCameraPreset('farmhouse');
      });
      this.labelsOverlay.appendChild(this.farmLabelEl);
    }

    _initThree() {
      const THREE = global.THREE;
      const w = this.container.clientWidth || 800;
      const h = this.container.clientHeight || 400;

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x07120d);
      this.scene.fog = new THREE.FogExp2(0x07120d, 0.014);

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

      // Lighting
      const ambient = new THREE.AmbientLight(0xbbf7d0, 0.58);
      this.scene.add(ambient);

      const sunLight = new THREE.DirectionalLight(0xfffbeb, 0.98);
      sunLight.position.set(14, 22, 12);
      sunLight.castShadow = true;
      this.scene.add(sunLight);

      const greenhouseGlow = new THREE.PointLight(0x4ade80, 0.75, 22);
      greenhouseGlow.position.set(8.5, 2.5, -1.5);
      this.scene.add(greenhouseGlow);

      const farmWarmLight = new THREE.PointLight(0xfbbf24, 0.9, 14);
      farmWarmLight.position.set(10.6, 2.2, -7.8);
      this.scene.add(farmWarmLight);

      // Ground Grid & Base
      const grid = new THREE.GridHelper(38, 38, 0x1e462d, 0x0f2618);
      grid.position.y = 0;
      this.scene.add(grid);

      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(38, 28),
        new THREE.MeshStandardMaterial({ color: 0x0b1c12, roughness: 0.95, metalness: 0.05 })
      );
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = -0.03;
      this.scene.add(ground);

      this._buildFarmLandscape(THREE);
      this._buildDynamicFarmhouse(THREE);
      this._buildDynamicPumpHouse(THREE);
      this._buildFieldJunctionsAndPond(THREE);
      this._buildFarmEquipment(THREE);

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

    _buildFarmLandscape(THREE) {
      // Zone A: North Row-Crop Plot
      const northSoil = new THREE.Mesh(
        new THREE.PlaneGeometry(16.5, 4.6),
        new THREE.MeshStandardMaterial({ color: 0x1c1917, roughness: 0.95 })
      );
      northSoil.rotation.x = -Math.PI / 2;
      northSoil.position.set(-2.5, 0.01, -9.8);
      this.scene.add(northSoil);

      const cropMat = new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.8 });
      for (let i = 0; i < 6; i++) {
        const row = new THREE.Mesh(new THREE.BoxGeometry(15.4, 0.24, 0.34), cropMat);
        row.position.set(-2.5, 0.12, -11.4 + i * 0.65);
        this.scene.add(row);
      }

      // Zone B West: Center-Pivot Circular Field + Rotating Boom + Sprinkler Mist
      const pivotRadius = 3.2;
      const pivotField = new THREE.Mesh(
        new THREE.CircleGeometry(pivotRadius, 36),
        new THREE.MeshStandardMaterial({ color: 0x14532d, roughness: 0.9, transparent: true, opacity: 0.55 })
      );
      pivotField.rotation.x = -Math.PI / 2;
      pivotField.position.set(-8.6, 0.01, -1.8);
      this.scene.add(pivotField);

      const pivotTrack = new THREE.Mesh(
        new THREE.RingGeometry(pivotRadius - 0.08, pivotRadius, 40),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.35 })
      );
      pivotTrack.rotation.x = -Math.PI / 2;
      pivotTrack.position.set(-8.6, 0.02, -1.8);
      this.scene.add(pivotTrack);

      const pivotGroup = new THREE.Group();
      pivotGroup.position.set(-8.6, 0.62, -1.8);
      const centerHub = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.24, 0.8, 12),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.6 })
      );
      centerHub.position.y = -0.25;
      pivotGroup.add(centerHub);

      const boom = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.06, pivotRadius, 8),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7 })
      );
      boom.rotation.z = Math.PI / 2;
      boom.position.x = pivotRadius / 2;
      pivotGroup.add(boom);

      // Sprinkler mist droplets suspended under pivot boom
      const dropGeo = new THREE.SphereGeometry(0.045, 6, 6);
      const dropMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.75 });
      for (let i = 0; i < 16; i++) {
        const drop = new THREE.Mesh(dropGeo, dropMat);
        const r = 0.5 + (i / 16) * (pivotRadius - 0.6);
        drop.position.set(r, -0.2, 0);
        pivotGroup.add(drop);
        this.pivotDrops.push({ mesh: drop, r, phase: Math.random() });
      }
      this.scene.add(pivotGroup);
      this.pivotArm = pivotGroup;

      // Zone B East: Translucent 3D Greenhouse
      const ghGroup = new THREE.Group();
      ghGroup.position.set(9.2, 0, -1.5);
      const ghBase = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.25, 4.6), new THREE.MeshStandardMaterial({ color: 0x1e293b }));
      ghBase.position.y = 0.125;
      ghGroup.add(ghBase);

      const ghGlass = new THREE.Mesh(
        new THREE.BoxGeometry(3.2, 1.45, 4.4),
        new THREE.MeshStandardMaterial({
          color: 0x86efac,
          emissive: 0x166534,
          emissiveIntensity: 0.45,
          transparent: true,
          opacity: 0.38,
          roughness: 0.15
        })
      );
      ghGlass.position.y = 0.95;
      ghGroup.add(ghGlass);

      const bedMat = new THREE.MeshStandardMaterial({ color: 0x22c55e });
      [-0.85, 0, 0.85].forEach((bx) => {
        const bed = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.32, 3.6), bedMat);
        bed.position.set(bx, 0.36, 0);
        ghGroup.add(bed);
      });
      this.scene.add(ghGroup);

      // Zone C: South Orchard Trees
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.9 });
      const leafMat = new THREE.MeshStandardMaterial({ color: 0x16a34a, roughness: 0.75 });
      const treePositions = [
        [8.5, 4.2], [10.4, 4.6], [8.2, 6.4], [10.2, 6.8],
        [-8.5, 4.4], [-10.4, 4.9], [-8.2, 6.5], [-10.3, 7.0]
      ];
      treePositions.forEach(([tx, tz]) => {
        const tree = new THREE.Group();
        tree.position.set(tx, 0, tz);
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, 0.85, 8), trunkMat);
        trunk.position.y = 0.42;
        const canopy = new THREE.Mesh(new THREE.DodecahedronGeometry(0.68, 0), leafMat);
        canopy.position.y = 1.2;
        tree.add(trunk);
        tree.add(canopy);
        this.scene.add(tree);
      });
    }

    /**
     * Dynamic Smart Farmhouse Homestead at (10.6, 0, -8.2):
     * - Barn-style timber & stone farmhouse + porch + glowing windows
     * - Chimney with animated rising smoke puffs
     * - Solar roof panels + spinning farm windmill tower
     * - Smart porch alert strobe + parked farm utility truck
     */
    _buildDynamicFarmhouse(THREE) {
      const fh = new THREE.Group();
      fh.position.set(10.6, 0, -8.2);
      this.farmhousePos = new THREE.Vector3(10.6, 3.3, -8.2);

      // Stone foundation pad & gravel yard
      const yard = new THREE.Mesh(
        new THREE.BoxGeometry(5.6, 0.08, 4.6),
        new THREE.MeshStandardMaterial({ color: 0x292524, roughness: 0.95 })
      );
      yard.position.y = 0.04;
      fh.add(yard);

      // Main house body
      const walls = new THREE.Mesh(
        new THREE.BoxGeometry(3.2, 1.85, 2.5),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.7 })
      );
      walls.position.set(0, 0.98, 0);
      fh.add(walls);

      // Pitched barn-red gable roof (2 angled halves)
      const roofMat = new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.55 });
      const roofL = new THREE.Mesh(new THREE.BoxGeometry(3.5, 0.14, 1.65), roofMat);
      roofL.position.set(0, 2.28, -0.68);
      roofL.rotation.x = -0.52;
      fh.add(roofL);

      const roofR = new THREE.Mesh(new THREE.BoxGeometry(3.5, 0.14, 1.65), roofMat);
      roofR.position.set(0, 2.28, 0.68);
      roofR.rotation.x = 0.52;
      fh.add(roofR);

      // Rooftop Solar Panel Array on front slope
      const solar = new THREE.Mesh(
        new THREE.BoxGeometry(2.1, 0.06, 0.95),
        new THREE.MeshStandardMaterial({ color: 0x1d4ed8, emissive: 0x1e3a8a, emissiveIntensity: 0.35, metalness: 0.7, roughness: 0.2 })
      );
      solar.position.set(0, 2.36, 0.7);
      solar.rotation.x = 0.52;
      fh.add(solar);

      // Front Porch Awning & Pillars
      const porchRoof = new THREE.Mesh(
        new THREE.BoxGeometry(3.3, 0.1, 0.95),
        new THREE.MeshStandardMaterial({ color: 0x7c2d12, roughness: 0.7 })
      );
      porchRoof.position.set(0, 1.35, 1.68);
      porchRoof.rotation.x = 0.18;
      fh.add(porchRoof);

      const pillarMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1 });
      [-1.4, 0, 1.4].forEach((px) => {
        const p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.25, 8), pillarMat);
        p.position.set(px, 0.68, 2.02);
        fh.add(p);
      });

      // Glowing Farmhouse Windows (front + sides)
      const winPositions = [
        [-0.95, 1.15, 1.26, 0],
        [0.95, 1.15, 1.26, 0],
        [-1.61, 1.15, 0, Math.PI / 2],
        [1.61, 1.15, 0, Math.PI / 2]
      ];
      winPositions.forEach(([wx, wy, wz, ry]) => {
        const wMat = new THREE.MeshStandardMaterial({
          color: 0xfef08a,
          emissive: 0xf59e0b,
          emissiveIntensity: 0.85
        });
        const win = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.56), wMat);
        win.position.set(wx, wy, wz);
        win.rotation.y = ry;
        if (ry === 0) win.position.z += 0.01;
        else win.position.x += wx > 0 ? 0.01 : -0.01;
        fh.add(win);
        this.farmWindows.push(wMat);
      });

      // Porch Smart Alert Beacon (green when normal, flashes red on leak/trip)
      this.farmAlertLight = new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0x22c55e })
      );
      this.farmAlertLight.position.set(0, 1.56, 1.98);
      fh.add(this.farmAlertLight);

      // Brick Chimney + Animated Rising Smoke Puffs
      const chimney = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 1.1, 0.42),
        new THREE.MeshStandardMaterial({ color: 0x7f1d1d, roughness: 0.85 })
      );
      chimney.position.set(-1.0, 2.55, -0.55);
      fh.add(chimney);

      const smokeGeo = new THREE.DodecahedronGeometry(0.18, 0);
      for (let i = 0; i < 8; i++) {
        const sMat = new THREE.MeshBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.45 });
        const puff = new THREE.Mesh(smokeGeo, sMat);
        puff.position.set(-1.0, 3.15 + i * 0.25, -0.55);
        fh.add(puff);
        this.smokePuffs.push({ mesh: puff, phase: i / 8 });
      }

      // Spinning Farm Windmill Tower next to Farmhouse
      const wmBase = new THREE.Group();
      wmBase.position.set(2.35, 0, -0.4);
      const tower = new THREE.Mesh(
        new THREE.CylinderGeometry(0.12, 0.45, 3.1, 4),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, wireframe: true })
      );
      tower.position.y = 1.55;
      wmBase.add(tower);

      const rotorGroup = new THREE.Group();
      rotorGroup.position.set(0, 3.1, 0.16);
      const hub = new THREE.Mesh(
        new THREE.CylinderGeometry(0.1, 0.1, 0.2, 10),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0 })
      );
      hub.rotation.x = Math.PI / 2;
      rotorGroup.add(hub);

      const bladeMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, side: THREE.DoubleSide });
      for (let b = 0; b < 6; b++) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.85, 0.03), bladeMat);
        const angle = (b / 6) * Math.PI * 2;
        blade.position.set(Math.cos(angle) * 0.45, Math.sin(angle) * 0.45, 0);
        blade.rotation.z = angle - Math.PI / 2;
        rotorGroup.add(blade);
      }
      wmBase.add(rotorGroup);
      this.windmillBlades = rotorGroup;
      fh.add(wmBase);

      // Parked Farm Utility Pickup Truck (lights up beacon when crew dispatched)
      const truck = new THREE.Group();
      truck.position.set(-2.0, 0.08, 1.55);
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.15, 0.42, 0.62),
        new THREE.MeshStandardMaterial({ color: 0x0284c7, metalness: 0.35, roughness: 0.4 })
      );
      body.position.y = 0.25;
      truck.add(body);
      const cab = new THREE.Mesh(
        new THREE.BoxGeometry(0.55, 0.34, 0.56),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.3 })
      );
      cab.position.set(0.12, 0.58, 0);
      truck.add(cab);
      this.tractorBeacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.1, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x334155 })
      );
      this.tractorBeacon.position.set(0.12, 0.82, 0);
      truck.add(this.tractorBeacon);
      fh.add(truck);

      this.scene.add(fh);
    }

    /**
     * Dynamic Borewell Pump House & Exposed Spinning Motor Flywheel at (-13.6, 0, -7)
     */
    _buildDynamicPumpHouse(THREE) {
      const pumpGroup = new THREE.Group();
      pumpGroup.position.set(-13.6, 0, -7);
      this.pumpHousePos = new THREE.Vector3(-13.6, 3.35, -7);

      const shed = new THREE.Mesh(
        new THREE.BoxGeometry(2.3, 1.55, 2.4),
        new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.35, roughness: 0.55 })
      );
      shed.position.y = 0.78;
      pumpGroup.add(shed);

      const roof = new THREE.Mesh(
        new THREE.ConeGeometry(1.95, 0.9, 4),
        new THREE.MeshStandardMaterial({ color: 0x0f766e, roughness: 0.45 })
      );
      roof.rotation.y = Math.PI / 4;
      roof.position.y = 1.98;
      pumpGroup.add(roof);

      // Exposed Borewell Motor Housing + Spinning Flywheel / Impeller on front side (+Z)
      const motorCasing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.45, 0.45, 0.75, 16),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.65, roughness: 0.3 })
      );
      motorCasing.rotation.x = Math.PI / 2;
      motorCasing.position.set(0, 0.68, 1.38);
      pumpGroup.add(motorCasing);

      const flywheelGroup = new THREE.Group();
      flywheelGroup.position.set(0, 0.68, 1.82);
      const wheelRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.42, 0.065, 10, 20),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.45 })
      );
      flywheelGroup.add(wheelRing);

      // 4 visible rotor spokes so rotation & coast-down is super clear
      const spokeMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.6 });
      for (let i = 0; i < 4; i++) {
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.07, 0.06), spokeMat);
        spoke.rotation.z = (i * Math.PI) / 4;
        flywheelGroup.add(spoke);
      }
      pumpGroup.add(flywheelGroup);
      this.pumpFlywheel = flywheelGroup;

      // ESP32 Wi-Fi Controller Box + LED on Pump House side
      const espBox = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 0.52, 0.16),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.5 })
      );
      espBox.position.set(1.22, 0.9, 0.35);
      pumpGroup.add(espBox);

      const espWifiLed = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
      );
      espWifiLed.position.set(1.32, 1.05, 0.35);
      pumpGroup.add(espWifiLed);

      // Motor Status Beacon on Pump House Roof Peak
      this.pumpBeacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 14, 14),
        new THREE.MeshBasicMaterial({ color: 0x22c55e })
      );
      this.pumpBeacon.position.set(0, 2.55, 0);
      pumpGroup.add(this.pumpBeacon);

      // Surge / Pressure Tank beside shed
      const boreTank = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.42, 1.35, 16),
        new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x0ea5e9, emissiveIntensity: 0.35 })
      );
      boreTank.position.set(-1.55, 0.68, 0.2);
      pumpGroup.add(boreTank);

      this.scene.add(pumpGroup);
    }

    _buildFieldJunctionsAndPond(THREE) {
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

      const pondGroup = new THREE.Group();
      pondGroup.position.set(0, 0, 7.5);
      const berm = new THREE.Mesh(
        new THREE.CylinderGeometry(2.05, 2.35, 0.75, 28, 1, true),
        new THREE.MeshStandardMaterial({ color: 0x44403c, side: THREE.DoubleSide, roughness: 0.9 })
      );
      berm.position.y = 0.37;
      pondGroup.add(berm);

      const water = new THREE.Mesh(
        new THREE.CylinderGeometry(1.92, 1.92, 0.55, 28),
        new THREE.MeshStandardMaterial({
          color: 0x0284c7,
          emissive: 0x0ea5e9,
          emissiveIntensity: 0.4,
          transparent: true,
          opacity: 0.78
        })
      );
      water.position.y = 0.28;
      pondGroup.add(water);

      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(2.05, 0.08, 10, 32),
        new THREE.MeshBasicMaterial({ color: 0x22c55e })
      );
      rim.rotation.x = Math.PI / 2;
      rim.position.y = 0.75;
      pondGroup.add(rim);
      this.scene.add(pondGroup);
    }

    _createTractor(THREE, bodyColorHex, rimColorHex) {
      const tractor = new THREE.Group();
      const bodyMat = new THREE.MeshStandardMaterial({ color: bodyColorHex, metalness: 0.35, roughness: 0.4 });
      const tireMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.9 });
      const rimMat = new THREE.MeshStandardMaterial({ color: rimColorHex, metalness: 0.4 });
      const glassMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55, roughness: 0.2 });

      // Chassis & Engine Hood
      const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.32, 0.72), new THREE.MeshStandardMaterial({ color: 0x334155 }));
      chassis.position.set(0, 0.42, 0);
      tractor.add(chassis);

      const hood = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.48, 0.66), bodyMat);
      hood.position.set(0.32, 0.78, 0);
      tractor.add(hood);

      // Exhaust stack
      const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.55, 8), new THREE.MeshStandardMaterial({ color: 0x475569 }));
      exhaust.position.set(0.45, 1.22, -0.22);
      tractor.add(exhaust);

      // Cab frame + roof
      const cabGlass = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.72, 0.68), glassMat);
      cabGlass.position.set(-0.42, 1.02, 0);
      tractor.add(cabGlass);

      const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.1, 0.78), bodyMat);
      cabRoof.position.set(-0.42, 1.42, 0);
      tractor.add(cabRoof);

      // Headlights
      const hlMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
      [-0.2, 0.2].forEach((hz) => {
        const hl = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), hlMat);
        hl.position.set(0.81, 0.76, hz);
        tractor.add(hl);
      });

      // Large Rear Wheels + Smaller Front Wheels
      const addWheel = (wx, wz, r, width) => {
        const wGroup = new THREE.Group();
        wGroup.position.set(wx, r, wz);
        const tire = new THREE.Mesh(new THREE.CylinderGeometry(r, r, width, 16), tireMat);
        tire.rotation.x = Math.PI / 2;
        const rim = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.55, r * 0.55, width + 0.03, 12), rimMat);
        rim.rotation.x = Math.PI / 2;
        wGroup.add(tire);
        wGroup.add(rim);
        tractor.add(wGroup);
      };
      addWheel(-0.45, 0.48, 0.44, 0.24);
      addWheel(-0.45, -0.48, 0.44, 0.24);
      addWheel(0.55, 0.44, 0.28, 0.18);
      addWheel(0.55, -0.44, 0.28, 0.18);

      return tractor;
    }

    _buildFarmEquipment(THREE) {
      // 1. Green & Yellow Tractor standing near North Row Crops
      const tractor1 = this._createTractor(THREE, 0x16a34a, 0xfacc15);
      tractor1.position.set(-10.8, 0, -10.5);
      tractor1.rotation.y = 0.25;
      this.scene.add(tractor1);

      // 2. Red Utility Tractor + Hay Trailer standing near Farmhouse HQ
      const tractor2 = this._createTractor(THREE, 0xdc2626, 0xfef08a);
      tractor2.position.set(6.4, 0, -9.8);
      tractor2.rotation.y = -0.25;
      this.scene.add(tractor2);

      const trailer = new THREE.Group();
      trailer.position.set(4.5, 0, -9.3);
      trailer.rotation.y = -0.25;
      const bed = new THREE.Mesh(
        new THREE.BoxGeometry(1.7, 0.14, 0.95),
        new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.85 })
      );
      bed.position.y = 0.38;
      trailer.add(bed);
      const tTireMat = new THREE.MeshStandardMaterial({ color: 0x1e293b });
      [-0.5, 0.5].forEach((tz) => {
        const tw = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.16, 12), tTireMat);
        tw.rotation.x = Math.PI / 2;
        tw.position.set(0, 0.24, tz);
        trailer.add(tw);
      });
      const hayMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.9 });
      [[-0.38, 0.66, -0.18], [0.32, 0.66, -0.18], [0, 0.66, 0.22]].forEach(([hx, hy, hz]) => {
        const bale = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.42, 12), hayMat);
        bale.rotation.z = Math.PI / 2;
        bale.position.set(hx, hy, hz);
        trailer.add(bale);
      });
      this.scene.add(trailer);

      // 3. Yellow Field Sprayer / Harvester Rig near West Center-Pivot Field
      const harvester = this._createTractor(THREE, 0xf59e0b, 0xe2e8f0);
      harvester.position.set(-13.2, 0, 1.4);
      harvester.rotation.y = 0.72;
      const sprayTank = new THREE.Mesh(
        new THREE.CylinderGeometry(0.32, 0.32, 0.85, 12),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 })
      );
      sprayTank.rotation.z = Math.PI / 2;
      sprayTank.position.set(-0.35, 1.65, 0);
      harvester.add(sprayTank);
      const wideBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.12, 0.12, 2.5),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.6 })
      );
      wideBar.position.set(-0.95, 0.62, 0);
      harvester.add(wideBar);
      this.scene.add(harvester);

      // 4. Mobile Water Bowser Tanker standing near South Farm Holding Pond
      const bowser = new THREE.Group();
      bowser.position.set(4.5, 0, 8.8);
      bowser.rotation.y = -0.45;
      const bFrame = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.12, 0.8),
        new THREE.MeshStandardMaterial({ color: 0x334155 })
      );
      bFrame.position.y = 0.34;
      bowser.add(bFrame);
      const bTank = new THREE.Mesh(
        new THREE.CylinderGeometry(0.38, 0.38, 1.25, 16),
        new THREE.MeshStandardMaterial({ color: 0x0284c7, metalness: 0.3, roughness: 0.4 })
      );
      bTank.rotation.z = Math.PI / 2;
      bTank.position.y = 0.74;
      bowser.add(bTank);
      [-0.45, 0.45].forEach((bz) => {
        const bw = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.16, 12), tTireMat);
        bw.rotation.x = Math.PI / 2;
        bw.position.set(0, 0.24, bz);
        bowser.add(bw);
      });
      this.scene.add(bowser);

      // 5. Spare HDPE Pipe Rack & Hay Bales beside Farmhouse / Pump House
      const rack = new THREE.Group();
      rack.position.set(-15.5, 0, -3.6);
      const spareMat = new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.4 });
      for (let i = 0; i < 4; i++) {
        const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.0, 10), spareMat);
        sp.rotation.x = Math.PI / 2;
        sp.position.set((i % 2) * 0.22, 0.14 + Math.floor(i / 2) * 0.2, 0);
        rack.add(sp);
      }
      this.scene.add(rack);

      [[13.4, 0.25, -5.0], [13.9, 0.25, -5.0], [13.65, 0.7, -5.0]].forEach(([bx, by, bz]) => {
        const hb = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.5, 12), hayMat);
        hb.rotation.z = Math.PI / 2;
        hb.position.set(bx, by, bz);
        this.scene.add(hb);
      });
    }

    _buildPipeSegment(THREE, seg) {
      const startVec = new THREE.Vector3(...seg.start);
      const endVec = new THREE.Vector3(...seg.end);
      const dir = new THREE.Vector3().subVectors(endVec, startVec);
      const length = dir.length();
      const mid = new THREE.Vector3().addVectors(startVec, endVec).multiplyScalar(0.5);

      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());

      const pipeGeo = new THREE.CylinderGeometry(seg.radius, seg.radius, length, 24, 1, false);
      const pipeMat = new THREE.MeshStandardMaterial({
        color: 0x22c55e,
        emissive: 0x14532d,
        emissiveIntensity: 0.45,
        metalness: 0.4,
        roughness: 0.3,
        transparent: true,
        opacity: 0.76
      });
      const pipeMesh = new THREE.Mesh(pipeGeo, pipeMat);
      pipeMesh.position.copy(mid);
      pipeMesh.quaternion.copy(quat);
      pipeMesh.userData.segId = seg.id;
      this.scene.add(pipeMesh);
      this.clickableMeshes.push(pipeMesh);

      const selectRing = new THREE.Mesh(
        new THREE.TorusGeometry(seg.radius + 0.14, 0.045, 10, 24),
        new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0 })
      );
      selectRing.position.copy(mid);
      selectRing.quaternion.copy(quat);
      selectRing.rotateX(Math.PI / 2);
      this.scene.add(selectRing);

      // MPU6050 / ADXL345 Accelerometer Module firmly fixed on pipe midpoint
      const sensorMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.16, 0.24),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, emissive: 0x22c55e, emissiveIntensity: 0.6 })
      );
      sensorMesh.position.set(mid.x, mid.y + seg.radius + 0.09, mid.z);
      this.scene.add(sensorMesh);

      // YF-S201 Inlet & Outlet Hall-Effect Flow Sensor Collars (blue rings at both ends)
      const yfMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x0369a1, emissiveIntensity: 0.35, metalness: 0.4 });
      [0.14, 0.86].forEach((frac) => {
        const collarPos = new THREE.Vector3().lerpVectors(startVec, endVec, frac);
        const collar = new THREE.Mesh(
          new THREE.CylinderGeometry(seg.radius + 0.07, seg.radius + 0.07, 0.24, 16),
          yfMat
        );
        collar.position.copy(collarPos);
        collar.quaternion.copy(quat);
        this.scene.add(collar);
      });

      // MPX5010DP Differential Pressure Sensor Pod offset beside midpoint
      const mpxPod = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.14, 0.22),
        new THREE.MeshStandardMaterial({ color: 0x0f766e, emissive: 0x14b8a6, emissiveIntensity: 0.4 })
      );
      mpxPod.position.set(mid.x + 0.36, mid.y + 0.22, mid.z + 0.36);
      this.scene.add(mpxPod);

      const acousticRing = new THREE.Mesh(
        new THREE.RingGeometry(0.25, 0.36, 32),
        new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide, transparent: true, opacity: 0.35 })
      );
      acousticRing.rotation.x = -Math.PI / 2;
      acousticRing.position.set(mid.x, 0.04, mid.z);
      this.scene.add(acousticRing);

      const flowParticles = [];
      const numFlow = 10;
      const fpGeo = new THREE.SphereGeometry(seg.radius * 0.34, 8, 8);
      for (let i = 0; i < numFlow; i++) {
        const fpMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc });
        const fp = new THREE.Mesh(fpGeo, fpMat);
        this.scene.add(fp);
        flowParticles.push({ mesh: fp, phase: i / numFlow });
      }

      const leakDroplets = [];
      const dropGeo = new THREE.SphereGeometry(0.065, 6, 6);
      for (let i = 0; i < 36; i++) {
        const dropMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0 });
        const drop = new THREE.Mesh(dropGeo, dropMat);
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

      // Segment Isolation Valve (V-0X) mounted near inlet
      const valveGroup = new THREE.Group();
      const valvePos = new THREE.Vector3().lerpVectors(startVec, endVec, 0.27);
      valveGroup.position.set(valvePos.x, valvePos.y + seg.radius + 0.16, valvePos.z);

      const valveStem = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.06, 0.26, 8),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.6 })
      );
      valveGroup.add(valveStem);

      const valveWheelMat = new THREE.MeshStandardMaterial({
        color: 0x22c55e,
        emissive: 0x16a34a,
        emissiveIntensity: 0.65,
        metalness: 0.4
      });
      const valveWheel = new THREE.Group();
      valveWheel.position.y = 0.14;
      const wheelTorus = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.045, 8, 18), valveWheelMat);
      wheelTorus.rotation.x = Math.PI / 2;
      valveWheel.add(wheelTorus);
      const wheelBar = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.05), valveWheelMat);
      valveWheel.add(wheelBar);
      valveGroup.add(valveWheel);
      this.scene.add(valveGroup);

      // Alternate Bypass Pipeline (BYP-0X) running parallel from start -> offset -> end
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
      const bypassMeshes = [];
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
        bypassMeshes.push(leg);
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
      if (this.modeBadge) this.modeBadge.textContent = '2.5D Farm Canvas';
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d');
      this.container.insertBefore(this.canvas, this.labelsOverlay);
      this.yaw = -0.65;
      this.pitch = 0.58;
      this.zoom = 1.0;

      let dragging = false;
      let lastX = 0;
      let lastY = 0;
      this.canvas.addEventListener('pointerdown', (e) => {
        dragging = true;
        lastX = e.clientX;
        lastY = e.clientY;
      });
      window.addEventListener('pointerup', () => { dragging = false; });
      window.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        this.yaw += (e.clientX - lastX) * 0.008;
        this.pitch = Math.max(0.2, Math.min(1.25, this.pitch + (e.clientY - lastY) * 0.006));
        lastX = e.clientX;
        lastY = e.clientY;
      });
      this.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.zoom = Math.max(0.65, Math.min(1.8, this.zoom - e.deltaY * 0.001));
      }, { passive: false });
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
        this.yaw = presetKey === 'overview' ? -0.65 : presetKey === 'zoneA' ? -0.35 : -0.85;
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
      const anyAlert = Object.values(this.snapshotsById).some((s) => s.scoreBreakdown.total >= 30);

      // 1. Dynamic Center-Pivot Boom + Sprinkler Droplets (only active while motor runs!)
      if (this.pivotArm) {
        this.pivotArm.rotation.y += dt * 0.32 * rpmFactor;
        this.pivotDrops.forEach((d) => {
          if (rpmFactor < 0.08) {
            d.mesh.visible = false;
          } else {
            d.mesh.visible = true;
            d.phase = (d.phase + dt * 1.4 * rpmFactor) % 1;
            d.mesh.position.y = -d.phase * 0.52;
          }
        });
      }

      // 2. Dynamic Borewell Pump Motor Flywheel & Status Beacon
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

      // 3. Dynamic Farmhouse: Chimney Smoke, Windmill, Warm Window Flicker, Porch Alert, Dispatch Truck
      if (this.windmillBlades) {
        this.windmillBlades.rotation.z -= dt * (1.8 + Math.sin(this.clockTime * 0.4) * 0.5);
      }

      this.smokePuffs.forEach((p) => {
        p.phase = (p.phase + dt * 0.24) % 1;
        p.mesh.position.y = 3.15 + p.phase * 2.2;
        p.mesh.position.x = -1.0 + Math.sin(p.phase * 5 + this.clockTime) * 0.18 + p.phase * 0.65;
        const s = 0.6 + p.phase * 1.6;
        p.mesh.scale.set(s, s, s);
        p.mesh.material.opacity = (1 - p.phase) * 0.48;
      });

      this.farmWindows.forEach((wMat, idx) => {
        const flicker = 0.72 + Math.sin(this.clockTime * 2.4 + idx * 1.3) * 0.12;
        wMat.emissiveIntensity = flicker;
      });

      if (this.farmAlertLight) {
        if (!motorOn || anyAlert) {
          const flash = Math.sin(this.clockTime * 8) > 0;
          this.farmAlertLight.material.color.setHex(flash ? 0xef4444 : 0xf59e0b);
        } else {
          this.farmAlertLight.material.color.setHex(0x22c55e);
        }
      }

      if (this.tractorBeacon) {
        if (this.anyDispatched) {
          const flash = Math.sin(this.clockTime * 9) > 0;
          this.tractorBeacon.material.color.setHex(flash ? 0xfbbf24 : 0x78350f);
        } else {
          this.tractorBeacon.material.color.setHex(0x334155);
        }
      }

      // 4. Update 6 Pipeline Segments
      Object.values(this.pipeObjects).forEach((obj) => {
        const snap = this.snapshotsById[obj.seg.id];
        const status = snap ? snap.status : 'normal';
        const score = snap ? snap.scoreBreakdown.total : 0;
        const valveOpen = snap ? snap.valveOpen : true;
        const bypassActive = snap ? snap.bypassActive : false;
        const vibRise = snap ? (snap.deltas.vibrationRiseG || 0) * 38 : 0;
        const flowOut = snap ? snap.sma.flowOut : obj.seg.baseFlow;
        const faultSeverity = snap ? snap.raw.faultSeverity : 0;

        // Isolation Valve V-0X color & 90-deg open/close rotation
        if (obj.valveWheel && obj.valveWheelMat) {
          const targetRotY = valveOpen ? 0 : Math.PI / 2;
          obj.valveWheel.rotation.y += (targetRotY - obj.valveWheel.rotation.y) * 0.2;
          const vCol = valveOpen ? 0x22c55e : 0xf59e0b;
          obj.valveWheelMat.color.setHex(vCol);
          obj.valveWheelMat.emissive.setHex(vCol);
        }

        // Alternate Bypass Pipeline BYP-0X glow & animated cyan water flow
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
            // Interpolate along 3-leg path: [0..0.15], [0.15..0.85], [0.85..1.0]
            const p = bp.phase;
            if (p < 0.15) {
              bp.mesh.position.lerpVectors(obj.bypassPts[0], obj.bypassPts[1], p / 0.15);
            } else if (p < 0.85) {
              bp.mesh.position.lerpVectors(obj.bypassPts[1], obj.bypassPts[2], (p - 0.15) / 0.70);
            } else {
              bp.mesh.position.lerpVectors(obj.bypassPts[2], obj.bypassPts[3], (p - 0.85) / 0.15);
            }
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

      // 5. Project 3D Motor Real-Time Data HUD Card & Farmhouse Badge
      if (this.motorLabelEl && this.pumpHousePos) {
        const mp = this.pumpHousePos.clone().project(this.camera);
        if (mp.z < 1) {
          const rawMx = (mp.x * 0.5 + 0.5) * w;
          const rawMy = (-mp.y * 0.5 + 0.5) * h;
          const cardHalfW = (this.motorLabelEl.offsetWidth || 210) / 2;
          const cardH = this.motorLabelEl.offsetHeight || 58;
          const clampedMx = Math.max(cardHalfW + 10, Math.min(w - cardHalfW - 10, rawMx));
          const clampedMy = Math.max(cardH + 10, Math.min(h - 24, rawMy));
          this.motorLabelEl.style.display = 'flex';
          this.motorLabelEl.style.left = `${clampedMx}px`;
          this.motorLabelEl.style.top = `${clampedMy}px`;
          const m = this.motorState || { on: true, autoTripped: false, voltage: 12, current: 2.4, powerW: 28.8, rpm: 2800, pwmPercent: 100, relayState: 'CLOSED' };
          if (!m.on) {
            this.motorLabelEl.className = 'motor-hud-3d tripped';
            this.motorLabelEl.innerHTML = `
              <div class="motor-hud-head"><span class="dot critical"></span><strong>12V DC MOTOR</strong> <span class="motor-hud-state mono">${m.autoTripped ? 'AUTO-OFF' : 'OFF'}</span></div>
              <div class="motor-hud-grid mono">
                <span>${m.voltage.toFixed(1)}V</span><span>${m.current.toFixed(2)}A</span><span>${m.powerW.toFixed(1)}W</span><span>${m.rpm} RPM</span>
              </div>
              <div class="motor-hud-sub mono">ESP32 Relay: ${m.relayState}</div>
            `;
          } else {
            this.motorLabelEl.className = 'motor-hud-3d running';
            this.motorLabelEl.innerHTML = `
              <div class="motor-hud-head"><span class="dot normal"></span><strong>12V DC MOTOR</strong> <span class="motor-hud-state mono">RUNNING</span></div>
              <div class="motor-hud-grid mono">
                <span>${m.voltage.toFixed(1)}V</span><span>${m.current.toFixed(2)}A</span><span>${m.powerW.toFixed(1)}W</span><span>${m.rpm} RPM</span>
              </div>
              <div class="motor-hud-sub mono">ESP32 Relay: CLOSED · PWM ${m.pwmPercent}%</div>
            `;
          }
        } else {
          this.motorLabelEl.style.display = 'none';
        }
      }

      if (this.farmLabelEl && this.farmhousePos) {
        const fp = this.farmhousePos.clone().project(this.camera);
        if (fp.z < 1) {
          this.farmLabelEl.style.display = 'flex';
          this.farmLabelEl.style.left = `${(fp.x * 0.5 + 0.5) * w}px`;
          this.farmLabelEl.style.top = `${(-fp.y * 0.5 + 0.5) * h}px`;
        } else {
          this.farmLabelEl.style.display = 'none';
        }
      }
    }

    _tickFallback(dt) {
      const ctx = this.ctx;
      const w = this.container.clientWidth || 800;
      const h = this.container.clientHeight || 400;
      ctx.clearRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(34, 197, 94, 0.14)';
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

      const rpmFactor = this.motorState ? this.motorState.rpmFactor : 1;

      global.HydroSim.SEGMENTS.forEach((seg) => {
        const snap = this.snapshotsById[seg.id];
        const status = snap ? snap.status : 'normal';
        const score = snap ? snap.scoreBreakdown.total : 0;
        const color = status === 'critical' ? '#ef4444' : status === 'watch' ? '#f59e0b' : '#22c55e';

        const p1 = this._projectFallback(...seg.start, w, h);
        const p2 = this._projectFallback(...seg.end, w, h);

        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(8, seg.radius * 34);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p1.sx, p1.sy);
        ctx.lineTo(p2.sx, p2.sy);
        ctx.stroke();

        if (rpmFactor > 0.05) {
          for (let i = 0; i < 6; i++) {
            const f = ((this.clockTime * 0.45 * rpmFactor + i / 6) % 1);
            const fx = p1.sx + (p2.sx - p1.sx) * f;
            const fy = p1.sy + (p2.sy - p1.sy) * f;
            ctx.fillStyle = '#bae6fd';
            ctx.beginPath();
            ctx.arc(fx, fy, 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        const labelEl = this.labelEls[seg.id];
        if (labelEl) {
          const midX = (p1.sx + p2.sx) / 2;
          const midY = (p1.sy + p2.sy) / 2 - 18;
          labelEl.style.display = 'flex';
          labelEl.style.left = `${midX}px`;
          labelEl.style.top = `${midY}px`;
          labelEl.className = `pipe-label-3d ${status}${seg.id === this.selectedSegId ? ' selected' : ''}`;
          labelEl.querySelector('.lbl-score').textContent = `${score}%`;
        }
      });
    }
  }

  global.HydroScene3D = {
    PipelineScene3D
  };
})(window);
