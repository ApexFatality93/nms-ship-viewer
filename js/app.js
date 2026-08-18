import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const els = {
	viewer: document.querySelector('#viewer'),
	modelSelect: document.querySelector('#model-select'),
	partControls: document.querySelector('#part-controls'),
	panelScroll: document.querySelector('.panel-scroll'),
	resetParts: document.querySelector('#reset-parts'),
	randomizeParts: document.querySelector('#randomize-parts'),
	resetCamera: document.querySelector('#reset-camera'),
	toggleGrid: document.querySelector('#toggle-grid'),
	autoRotate: document.querySelector('#auto-rotate'),
	takeScreenshot: document.querySelector('#take-screenshot'),
	viewFront: document.querySelector('#view-front'),
	viewSide: document.querySelector('#view-side'),
	viewTop: document.querySelector('#view-top'),
	zoomIn: document.querySelector('#zoom-in'),
	zoomOut: document.querySelector('#zoom-out'),
	rotateLeft: document.querySelector('#rotate-left'),
	rotateRight: document.querySelector('#rotate-right'),
	loadingScreen: document.querySelector('#loading-screen'),
	loadingLabel: document.querySelector('#loading-label'),
	progressFill: document.querySelector('#progress-fill'),
	progressLabel: document.querySelector('#progress-label'),
	selectionSummary: document.querySelector('#selection-summary')
};

const GROUP_LABELS = {
	_BODY_: 'Body',
	_WINGS_: 'Wing style',
	_SAILS_: 'Sail shape',
	_TIPS_: 'Sail tips',
	_COCKPIT_: 'Cockpit',
	_ENGINE_: 'Engine',
	_SUBWINGS_: 'Sub-wing style',
	_WING_PROFILE_: 'Wing profile',
	_DETAILACC_: 'Detail style',
	_THRUSTER_: 'Thruster style',
};

const state = {
	catalog: [],
	entry: null,
	rules: null,
	model: null,
	descriptorNodes: new Map(),
	selections: new Map(),
	defaultCamera: null,
	gridVisible: true,
	autoRotating: false,
	loadToken: 0
};

// ---------- Three.js scene ----------
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 100000);
camera.position.set(10, 7, 12);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.10;
renderer.shadowMap.enabled = false;
els.viewer.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.screenSpacePanning = true;
controls.minDistance = 0.01;
controls.maxDistance = 100000;

controls.autoRotate = false;
controls.autoRotateSpeed = 1.1;

renderer.domElement.tabIndex = 0;
renderer.domElement.setAttribute('aria-label', 'Ship model. Use arrow keys to pan.');
controls.listenToKeyEvents(renderer.domElement);

// ---------- Lighting ----------
const pmremGenerator = new THREE.PMREMGenerator(renderer);
const roomEnvironment = new RoomEnvironment();
scene.environment = pmremGenerator.fromScene(roomEnvironment, 0.04).texture;
roomEnvironment.dispose();
pmremGenerator.dispose();
scene.environmentIntensity = 0.4;
scene.add(new THREE.HemisphereLight(0xd8edff, 0x182131, 0.5));
const keyLight = new THREE.DirectionalLight(0xffffff, 2.6);
keyLight.position.set(6, 10, 8);
scene.add(keyLight);
const rimLight = new THREE.DirectionalLight(0x7f9dff, 1.5);
rimLight.position.set(-8, 4, -10);
scene.add(rimLight);

const grid = new THREE.GridHelper(40, 40, 0x41516b, 0x202a39);
const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material];
gridMaterials.forEach((material) => {
	material.transparent = true;
	material.opacity = 0.23;
	material.depthWrite = false;
});
scene.add(grid);

const dracoLoader = new DRACOLoader()
	.setDecoderPath('./js/vendor/three/addons/libs/draco/');
dracoLoader.preload();

const loader = new GLTFLoader().setDRACOLoader(dracoLoader);

let renderPending = true;

function requestRender() {
	renderPending = true;
}

controls.addEventListener('change', requestRender);

function resizeRenderer() {
	const width = els.viewer.clientWidth;
	const height = els.viewer.clientHeight;
	if (!width || !height) return;
	renderer.setSize(width, height, false);
	camera.aspect = width / height;
	camera.updateProjectionMatrix();
	requestRender();
}

new ResizeObserver(resizeRenderer).observe(els.viewer);
resizeRenderer();

function animate() {
	requestAnimationFrame(animate);

	if (controls.update() || renderPending) {
		renderer.render(scene, camera);
		renderPending = false;
	}
}
animate();

// ---------- Data + model loading ----------
async function init() {
	try {
		const response = await fetch('./data/catalog.json');
		if (!response.ok) throw new Error(`Could not load catalog.json (${response.status})`);
		state.catalog = await response.json();
		if (!Array.isArray(state.catalog) || state.catalog.length === 0) throw new Error('The model catalog is empty.');

		els.modelSelect.innerHTML = '';
		state.catalog.forEach((entry) => {
			const option = document.createElement('option');
			option.value = entry.id;
			option.textContent = entry.name;
			els.modelSelect.append(option);
		});
		els.modelSelect.disabled = state.catalog.length <= 1;

		els.modelSelect.addEventListener('change', () => {
			loadEntry(els.modelSelect.value).catch((error) => showLoadError(error));
		});

		const requested = readUrlConfig();
		const opening = requested && knownShipId(requested.id) ? requested : null;

		window.addEventListener('hashchange', () => {
			const target = readUrlConfig();
			if (!target || !knownShipId(target.id)) return;

			if (target.id !== state.entry?.id) {
				loadEntry(target.id, target.code).catch((error) => showLoadError(error));
				return;
			}
			if (!state.rules) return;

			applyEncodedSelections(target.code);
			applyModelRules();
			renderPartControls({ preserveScroll: false });
			updateSelectionSummary();
		});

		await loadEntry(opening ? opening.id : state.catalog[0].id, opening?.code);
	} catch (error) {
		showLoadError(error, { fatal: true });
	}
}

async function loadEntry(id, encodedSelections = null) {
	const entry = state.catalog.find((candidate) => candidate.id === id);
	if (!entry) throw new Error(`Unknown model id: ${id}`);

	const token = ++state.loadToken;
	const isCurrent = () => token === state.loadToken;

	state.entry = entry;
	state.selections.clear();
	els.modelSelect.value = entry.id;
	els.loadingLabel.textContent = fileName(entry.model);
	setStatus('loading');
	showLoading();

	if (state.model) {
		scene.remove(state.model);
		disposeObject(state.model);
		state.model = null;
		requestRender();
	}

	const [rulesResult, modelResult] = await Promise.allSettled([
		fetchJson(entry.rules),
		loadGlb(entry.model, isCurrent)
	]);

	const superseded = !isCurrent();
	const rulesFailed = rulesResult.status === 'rejected';

	if (modelResult.status === 'fulfilled' && (superseded || rulesFailed)) {
		disposeObject(modelResult.value.scene);
	}

	if (superseded) return;
	if (rulesFailed) throw rulesResult.reason;
	if (modelResult.status === 'rejected') throw modelResult.reason;

	const rules = rulesResult.value;
	installModel(modelResult.value);

	state.rules = rules;
	rebuildDescriptorNodeMap();
	initializeSelections();
	if (encodedSelections) applyEncodedSelections(encodedSelections);
	applyModelRules();
	renderPartControls({ preserveScroll: false });
	updateSelectionSummary();
	updateUrlConfig();

	frameVisibleModel(true);
	positionGrid();

	hideLoading();
	setStatus('ready');
}

async function fetchJson(url) {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
	return response.json();
}

function restoreInstancedLod0Children(root) {
	const groups = new Map();
	let repairedTargets = 0;
	let restoredChildren = 0;

	root.traverse((object) => {
		if (!object.isMesh || !object.name) return;

		const runtimeName = THREE.PropertyBinding.sanitizeNodeName(object.name);
		const baseName = runtimeName.replace(/\d{3}$/i, '');

		if (!/LOD0$/i.test(baseName)) return;

		if (!groups.has(baseName)) groups.set(baseName, []);
		groups.get(baseName).push(object);
	});

	for (const instances of groups.values()) {
		if (instances.length < 2) continue;

		const source = instances.find((object) => object.children.length > 0);
		if (!source) continue;

		for (const target of instances) {
			if (target === source || target.children.length > 0) continue;

			for (const child of source.children) {
				target.add(child.clone(true));
				restoredChildren += 1;
			}

			repairedTargets += 1;
		}
	}

	console.info(
		`[NMS viewer] Repaired ${repairedTargets} repeated LOD0 nodes; ` +
		`restored ${restoredChildren} child nodes.`
	);
}

function runtimeNodeNameKey(name) {
	return THREE.PropertyBinding
		.sanitizeNodeName(String(name || ''))
		.toLowerCase();
}

function repairTransparentDecalMaterials(root) {
	const repaired = new Set();

	root.traverse((object) => {
		if (!object.isMesh || !object.material) return;

		const materials = Array.isArray(object.material)
			? object.material
			: [object.material];

		for (const material of materials) {
			if (!material) continue;

			if (/^decals_NumberDecal1$/i.test(material.name || '')) {
				material.transparent = true;
				material.alphaTest = 0.02;
				material.depthWrite = false;
				material.needsUpdate = true;
				repaired.add(material.uuid);
			}
		}
	});

	console.info(
		`[NMS viewer] Repaired ${repaired.size} transparent decal material(s).`
	);
}

function loadGlb(url, isCurrent) {
	return new Promise((resolve, reject) => {
		loader.load(
			url,
			resolve,
			(event) => { if (isCurrent()) updateProgress(event); },
			reject
		);
	});
}

function installModel(gltf) {
	const model = gltf.scene;
	model.name ||= 'LoadedModel';
	restoreInstancedLod0Children(model);
	repairTransparentDecalMaterials(model);
	scene.add(model);
	applyTechnicalVisibilityFilters(model);
	state.model = model;
	requestRender();
}

function updateProgress(event) {
	const loadedMb = event.loaded / 1024 / 1024;
	if (event.total > 0) {
		const percent = Math.min(100, (event.loaded / event.total) * 100);
		els.progressFill.style.width = `${percent.toFixed(1)}%`;
		els.progressLabel.textContent = `${percent.toFixed(0)}% · ${loadedMb.toFixed(1)} MB / ${(event.total / 1024 / 1024).toFixed(1)} MB`;
	} else {
		els.progressFill.style.width = '18%';
		els.progressLabel.textContent = `${loadedMb.toFixed(1)} MB loaded`;
	}
}

function applyTechnicalVisibilityFilters(root) {

	root.traverse((object) => {
		const name = object.name || '';

		if (/LOD[1-9]/i.test(name)) {
			object.visible = false;
		}

		if (/collision/i.test(name)) {
			object.visible = false;
		}

		if (/xnever/i.test(name)) {
			object.visible = false;
		}

		if (object.isMesh) {
			object.frustumCulled = true;
		}
	});

}

// ---------- Descriptor tree ----------
function rebuildDescriptorNodeMap() {
	state.descriptorNodes.clear();
	if (!state.model || !state.rules) return;

	const modelNameMap = new Map();

	state.model.traverse((object) => {
		if (!object.name) return;

		const key = runtimeNodeNameKey(object.name);

		if (!modelNameMap.has(key)) {
			modelNameMap.set(key, []);
		}

		modelNameMap.get(key).push(object);
	});

	walkAllDescriptors(state.rules.root, (descriptor) => {
		const candidateNames = [
			descriptor.name,
			descriptor.id,
			...(descriptor.model_names || [])
		].filter(Boolean);

		const matches = [];

		for (const candidateName of candidateNames) {
			const found = modelNameMap.get(runtimeNodeNameKey(candidateName));

			if (found) {
				matches.push(...found);
			}
		}

		state.descriptorNodes.set(
			descriptorKey(descriptor),
			[...new Set(matches)]
		);
	});
}

function walkAllDescriptors(container, callback) {
	if (!container?.lists) return;
	for (const list of container.lists) {
		for (const descriptor of list.descriptors || []) {
			callback(descriptor, list);
			walkAllDescriptors(descriptor.children, callback);
		}
	}
}

function descriptorKey(descriptor) {
	return descriptor.name || descriptor.id;
}

function initializeSelections() {
	state.selections.clear();
	seedSelections(state.rules.root, 'root');
}

function seedSelections(container, parentPath) {
	if (!container?.lists) return;
	container.lists.forEach((list, listIndex) => {
		if (!list.descriptors?.length) return;
		const path = listPath(parentPath, list, listIndex);
		const selected = list.descriptors[0];
		state.selections.set(path, descriptorKey(selected));
		seedSelections(selected.children, `${path}/${descriptorKey(selected)}`);
	});
}

function randomizeSelections() {
	state.selections.clear();
	seedRandomSelections(state.rules.root, 'root');
}

function seedRandomSelections(container, parentPath) {
	if (!container?.lists) return;
	container.lists.forEach((list, listIndex) => {
		if (!list.descriptors?.length) return;
		const path = listPath(parentPath, list, listIndex);
		const chosen = list.descriptors[Math.floor(Math.random() * list.descriptors.length)];
		state.selections.set(path, descriptorKey(chosen));
		seedRandomSelections(chosen.children, `${path}/${descriptorKey(chosen)}`);
	});
}

function encodeSelections() {
	if (!state.rules) return '';
	const digits = [];

	const walk = (container, parentPath) => {
		if (!container?.lists) return;
		container.lists.forEach((list, listIndex) => {
			if (!list.descriptors?.length) return;
			const path = listPath(parentPath, list, listIndex);
			const selected = getSelectedDescriptor(list, path);
			if (list.descriptors.length > 1) {
				digits.push(Math.max(0, list.descriptors.indexOf(selected)).toString(36));
			}
			walk(selected.children, `${path}/${descriptorKey(selected)}`);
		});
	};

	walk(state.rules.root, 'root');
	return digits.join('');
}

function applyEncodedSelections(code) {
	if (!state.rules) return false;
	const digits = [...String(code || '')];
	let cursor = 0;
	let exact = true;

	state.selections.clear();

	const walk = (container, parentPath) => {
		if (!container?.lists) return;
		container.lists.forEach((list, listIndex) => {
			if (!list.descriptors?.length) return;
			const path = listPath(parentPath, list, listIndex);
			let index = 0;

			if (list.descriptors.length > 1) {
				const parsed = parseInt(digits[cursor++] ?? '', 36);
				if (Number.isInteger(parsed) && parsed >= 0 && parsed < list.descriptors.length) {
					index = parsed;
				} else {
					exact = false;
				}
			}

			const chosen = list.descriptors[index];
			state.selections.set(path, descriptorKey(chosen));
			walk(chosen.children, `${path}/${descriptorKey(chosen)}`);
		});
	};

	walk(state.rules.root, 'root');
	return exact && cursor === digits.length;
}

function readUrlConfig() {
	const raw = decodeURIComponent(window.location.hash.replace(/^#/, ''));
	if (!raw) return null;
	const separator = raw.indexOf('/');
	const id = separator === -1 ? raw : raw.slice(0, separator);
	const code = separator === -1 ? '' : raw.slice(separator + 1);
	return id ? { id, code } : null;
}

function updateUrlConfig() {
	if (!state.entry || !state.rules) return;
	const code = encodeSelections();
	const hash = `#${state.entry.id}${code ? `/${code}` : ''}`;
	if (window.location.hash === hash) return;

	window.history.replaceState(null, '', hash);
}

function knownShipId(id) {
	return state.catalog.some((entry) => entry.id === id);
}

function listPath(parentPath, list, listIndex) {
	return `${parentPath}/${listIndex}:${list.type_id || 'LIST'}`;
}

function getSelectedDescriptor(list, path) {
	const selectedKey = state.selections.get(path);
	return list.descriptors.find((descriptor) => descriptorKey(descriptor) === selectedKey) || list.descriptors[0];
}

function applyModelRules() {
 
	for (const nodes of state.descriptorNodes.values()) {
		nodes.forEach((node) => { node.visible = false; });
	}

	applySelectedBranch(state.rules.root, 'root');

	positionGrid();
	requestRender();
}

function applySelectedBranch(container, parentPath) {
	if (!container?.lists) return;
	container.lists.forEach((list, listIndex) => {
		if (!list.descriptors?.length) return;
		const path = listPath(parentPath, list, listIndex);
		const selected = getSelectedDescriptor(list, path);
		state.selections.set(path, descriptorKey(selected));

		const nodes = state.descriptorNodes.get(descriptorKey(selected)) || [];
		nodes.forEach((node) => { node.visible = true; });

		applySelectedBranch(selected.children, `${path}/${descriptorKey(selected)}`);
	});
}

function renderPartControls({ preserveScroll = true } = {}) {
	const scroller = els.panelScroll;
	const previousScroll = preserveScroll ? scroller?.scrollTop ?? 0 : 0;

	const active = document.activeElement;
	const focusedOption = els.partControls.contains(active) && active.dataset.path
		? { path: active.dataset.path, descriptor: active.dataset.descriptor }
		: null;

	els.partControls.innerHTML = '';
	renderContainer(state.rules.root, 'root', els.partControls, 0);

	if (scroller) scroller.scrollTop = previousScroll;
	if (focusedOption) restoreOptionFocus(focusedOption);
}

function restoreOptionFocus({ path, descriptor }) {

	let exact = null;
	let sameSlot = null;

	for (const option of els.partControls.querySelectorAll('.part-option')) {
		if (option.dataset.path !== path) continue;
		sameSlot ??= option;
		if (option.dataset.descriptor === descriptor) {
			exact = option;
			break;
		}
	}

	(exact ?? sameSlot)?.focus({ preventScroll: true });
}

function renderContainer(container, parentPath, mount, depth) {
	if (!container?.lists) return;

	container.lists.forEach((list, listIndex) => {
		if (!list.descriptors?.length) return;
		const path = listPath(parentPath, list, listIndex);
		const selected = getSelectedDescriptor(list, path);

		if (list.descriptors.length > 1) {
			const group = document.createElement('div');
			group.className = `part-group${depth > 0 ? ' nested' : ''}`;

			const header = document.createElement('div');
			header.className = 'part-group-header';
			header.innerHTML = `<span class="part-group-title">${escapeHtml(prettyGroupName(list.type_id))}</span><span class="part-group-count">${list.descriptors.length} options</span>`;
			group.append(header);

			const options = document.createElement('div');
			options.className = 'part-options';

			list.descriptors.forEach((descriptor) => {
				const active = descriptorKey(descriptor) === descriptorKey(selected);
				const button = document.createElement('button');
				button.type = 'button';
				button.className = 'part-option';
				button.setAttribute('aria-pressed', String(active));
				button.dataset.path = path;
				button.dataset.descriptor = descriptorKey(descriptor);
				button.innerHTML = `<span class="option-indicator" aria-hidden="true"></span><span class="option-label">${escapeHtml(prettyDescriptorName(descriptor))}</span>`;
				button.addEventListener('click', () => selectDescriptor(path, descriptor));
				options.append(button);
			});

			group.append(options);

			if (selected.children?.lists?.length) {
				const childMount = document.createElement('div');
				childMount.className = 'child-groups';
				renderContainer(selected.children, `${path}/${descriptorKey(selected)}`, childMount, depth + 1);
				if (childMount.children.length) group.append(childMount);
			}

			mount.append(group);
		} else {

			renderContainer(selected.children, `${path}/${descriptorKey(selected)}`, mount, depth);
		}
	});
}

function selectDescriptor(path, descriptor) {
	state.selections.set(path, descriptorKey(descriptor));
	seedSelectionsIfMissing(descriptor.children, `${path}/${descriptorKey(descriptor)}`);
	applyModelRules();
	renderPartControls();
	updateSelectionSummary();
	updateUrlConfig();
}

function seedSelectionsIfMissing(container, parentPath) {
	if (!container?.lists) return;
	container.lists.forEach((list, listIndex) => {
		if (!list.descriptors?.length) return;
		const path = listPath(parentPath, list, listIndex);
		if (!state.selections.has(path)) state.selections.set(path, descriptorKey(list.descriptors[0]));
		const selected = getSelectedDescriptor(list, path);
		seedSelectionsIfMissing(selected.children, `${path}/${descriptorKey(selected)}`);
	});
}

function updateSelectionSummary() {
	els.selectionSummary.innerHTML = '';
	const entries = [];
	collectVisibleSelections(state.rules.root, 'root', entries);

	entries
		.filter(({ list }) => list.descriptors.length > 1)
		.forEach(({ list, descriptor }) => {
			const chip = document.createElement('span');
			chip.className = 'summary-chip';
			chip.innerHTML = `<b>${escapeHtml(prettyGroupName(list.type_id))}:</b> ${escapeHtml(prettyDescriptorName(descriptor))}`;
			els.selectionSummary.append(chip);
		});
}

function collectVisibleSelections(container, parentPath, output) {
	if (!container?.lists) return;
	container.lists.forEach((list, listIndex) => {
		if (!list.descriptors?.length) return;
		const path = listPath(parentPath, list, listIndex);
		const descriptor = getSelectedDescriptor(list, path);
		output.push({ list, descriptor, path });
		collectVisibleSelections(descriptor.children, `${path}/${descriptorKey(descriptor)}`, output);
	});
}

// ---------- Camera + viewer helpers ----------
function getVisibleBoundingBox() {
	const box = new THREE.Box3();
	const tempBox = new THREE.Box3();
	let hasGeometry = false;

	state.model?.updateMatrixWorld(true);
	state.model?.traverseVisible((object) => {
		if (!object.isMesh || !object.geometry) return;
		if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
		if (!object.geometry.boundingBox || object.geometry.boundingBox.isEmpty()) return;
		tempBox.copy(object.geometry.boundingBox).applyMatrix4(object.matrixWorld);
		box.union(tempBox);
		hasGeometry = true;
	});

	return hasGeometry ? box : null;
}

// Viewing directions, as offsets from the model's centre towards the camera.
// These ships are modelled nose-towards +Z, so Front looks the nose in the face
// and Side gives a profile with the nose to the left. Top is nudged towards −Z
// on purpose: straight down +Y is the OrbitControls gimbal pole, where the
// azimuth is undefined and the view can flip on the next drag, and the sign of
// that nudge is what puts the nose at the top of the screen.
//
// `iso` has no button of its own. It is the default argument of
// frameVisibleModel, so it is the angle a model is framed at when it loads and
// the one Reset View replays afterwards.
const VIEW_DIRECTIONS = {
	iso: new THREE.Vector3(1, 0.55, 1),
	front: new THREE.Vector3(0, 0.08, 1),
	side: new THREE.Vector3(1, 0.08, 0),
	top: new THREE.Vector3(0, 1, -0.06)
};

function frameVisibleModel(saveAsDefault = false, viewDirection = VIEW_DIRECTIONS.iso) {
	const box = getVisibleBoundingBox();
	if (!box) return;

	const size = box.getSize(new THREE.Vector3());
	const center = box.getCenter(new THREE.Vector3());
	const maxSize = Math.max(size.x, size.y, size.z);
	if (!Number.isFinite(maxSize) || maxSize <= 0) return;

	const fov = THREE.MathUtils.degToRad(camera.fov);
	const fitHeightDistance = maxSize / (2 * Math.tan(fov / 2));
	const fitWidthDistance = fitHeightDistance / Math.max(camera.aspect, 0.1);
	const distance = 1.45 * Math.max(fitHeightDistance, fitWidthDistance);

	const direction = viewDirection.clone().normalize();
	camera.position.copy(center).add(direction.multiplyScalar(distance));
	camera.near = Math.max(distance / 1000, 0.01);
	camera.far = Math.max(distance * 100, 1000);
	camera.updateProjectionMatrix();
	controls.target.copy(center);
	controls.minDistance = maxSize * 0.04;
	controls.maxDistance = maxSize * 14;
	controls.update();
	requestRender();

	if (saveAsDefault) {
		state.defaultCamera = {
			position: camera.position.clone(),
			target: controls.target.clone(),
			near: camera.near,
			far: camera.far
		};
	}
}

function resetCamera() {
	if (!state.defaultCamera) return frameVisibleModel(true);
	camera.position.copy(state.defaultCamera.position);
	camera.near = state.defaultCamera.near;
	camera.far = state.defaultCamera.far;
	camera.updateProjectionMatrix();
	controls.target.copy(state.defaultCamera.target);
	controls.update();
	requestRender();
}

function positionGrid() {
	const box = getVisibleBoundingBox();
	if (!box) return;
	const size = box.getSize(new THREE.Vector3());
	const center = box.getCenter(new THREE.Vector3());
	const span = Math.max(size.x, size.z, 1);
	grid.scale.setScalar(span / 16);
	grid.position.set(center.x, box.min.y, center.z);
	requestRender();
}

// ---------- UI actions ----------
els.resetParts.addEventListener('click', () => {

	if (!state.rules) return;
	initializeSelections();
	applyModelRules();
	renderPartControls();
	updateSelectionSummary();
	updateUrlConfig();
});

els.randomizeParts.addEventListener('click', () => {
	if (!state.rules) return;
	randomizeSelections();
	applyModelRules();
	renderPartControls();
	updateSelectionSummary();
	updateUrlConfig();
});

els.resetCamera.addEventListener('click', resetCamera);
els.toggleGrid.addEventListener('click', () => {
	state.gridVisible = !state.gridVisible;
	grid.visible = state.gridVisible;
	els.toggleGrid.classList.toggle('active', state.gridVisible);
	els.toggleGrid.setAttribute('aria-pressed', String(state.gridVisible));
	requestRender();
});

els.autoRotate.addEventListener('click', () => {
	state.autoRotating = !state.autoRotating;
	controls.autoRotate = state.autoRotating;
	els.autoRotate.classList.toggle('active', state.autoRotating);
	els.autoRotate.setAttribute('aria-pressed', String(state.autoRotating));
	requestRender();
});

els.takeScreenshot.addEventListener('click', takeScreenshot);

// ---------- Camera presets and nudges ----------
els.viewFront.addEventListener('click', () => frameVisibleModel(false, VIEW_DIRECTIONS.front));
els.viewSide.addEventListener('click', () => frameVisibleModel(false, VIEW_DIRECTIONS.side));
els.viewTop.addEventListener('click', () => frameVisibleModel(false, VIEW_DIRECTIONS.top));

const ZOOM_STEP = 1.25;
const ROTATE_STEP = THREE.MathUtils.degToRad(15);
const WORLD_UP = new THREE.Vector3(0, 1, 0);

function nudgeZoom(factor) {
	const offset = camera.position.clone().sub(controls.target);
	const distance = THREE.MathUtils.clamp(
		offset.length() * factor,
		controls.minDistance,
		controls.maxDistance
	);
	camera.position.copy(controls.target).add(offset.setLength(distance));
	controls.update();
	requestRender();
}

function nudgeRotate(radians) {
	const offset = camera.position.clone().sub(controls.target);
	offset.applyAxisAngle(WORLD_UP, radians);
	camera.position.copy(controls.target).add(offset);
	controls.update();
	requestRender();
}

els.zoomIn.addEventListener('click', () => nudgeZoom(1 / ZOOM_STEP));
els.zoomOut.addEventListener('click', () => nudgeZoom(ZOOM_STEP));
els.rotateLeft.addEventListener('click', () => nudgeRotate(ROTATE_STEP));
els.rotateRight.addEventListener('click', () => nudgeRotate(-ROTATE_STEP));

// ---------- Screenshot ----------
function screenshotName() {
	const ship = (state.entry?.name || 'model').toLowerCase().replace(/[^a-z0-9]+/g, '-');
	const now = new Date();
	const pad = (value) => String(value).padStart(2, '0');
	const stamp =
		`${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
		`-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	return `nms-${ship}-${stamp}.png`;
}

function takeScreenshot() {

	renderer.render(scene, camera);
	const source = renderer.domElement;
	if (!source.width || !source.height) return;

	const output = document.createElement('canvas');
	output.width = source.width;
	output.height = source.height;
	const ctx = output.getContext('2d');

	const backdrop = ctx.createLinearGradient(0, 0, 0, output.height);
	backdrop.addColorStop(0, '#0a101a');
	backdrop.addColorStop(0.66, '#070b12');
	backdrop.addColorStop(1, '#05080d');
	ctx.fillStyle = backdrop;
	ctx.fillRect(0, 0, output.width, output.height);

	const glow = ctx.createRadialGradient(
		output.width * 0.5, output.height * 0.44, 0,
		output.width * 0.5, output.height * 0.44, Math.max(output.width, output.height) * 0.36
	);
	glow.addColorStop(0, 'rgba(72, 99, 133, 0.18)');
	glow.addColorStop(1, 'rgba(72, 99, 133, 0)');
	ctx.fillStyle = glow;
	ctx.fillRect(0, 0, output.width, output.height);

	ctx.drawImage(source, 0, 0);

	output.toBlob((blob) => {
		if (!blob) return;
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = screenshotName();
		document.body.append(link);
		link.click();
		link.remove();
 
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}, 'image/png');
}

// ---------- Utilities ----------
function prettyGroupName(typeId = '') {
	if (GROUP_LABELS[typeId]) return GROUP_LABELS[typeId];
	return normalizeName(typeId);
}

function prettyDescriptorName(descriptor) {
	return descriptor.label || normalizeName(descriptor.name || descriptor.id || 'Part');
}

function normalizeName(value) {
	return String(value)
		.replace(/^_+|_+$/g, '')
		.replace(/_/g, ' ')
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/\b\w/g, (char) => char.toUpperCase());
}

function fileName(path) {
	return String(path).split('/').pop() || path;
}

function escapeHtml(value) {
	return String(value)
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#039;');
}

function setStatus(stateName) {
	document.body.dataset.viewerState = stateName;
}

function showLoading() {
	els.progressFill.style.width = '0%';
	els.progressLabel.textContent = 'Preparing model…';
	els.loadingScreen.classList.remove('hidden');
}

function hideLoading() {
	els.progressFill.style.width = '100%';
	els.loadingScreen.classList.add('hidden');
}

function showLoadError(error, { fatal = false } = {}) {
	console.error(error);
	setStatus('error');
	els.loadingScreen.classList.add('hidden');

	state.rules = null;
	state.entry = null;
	state.descriptorNodes.clear();
	state.selections.clear();

	const advice = fatal
		? 'Run this site through a local web server or deploy it to static hosting; browsers will block GLB/JSON loading from a file:// URL.'
		: 'Choose another ship to try again.';

	els.selectionSummary.innerHTML = '';
	els.partControls.innerHTML = `<div class="error-card"><strong>Viewer error</strong><br>${escapeHtml(error?.message || String(error))}<br><br>${advice}</div>`;
}

function disposeObject(root) {
	root.traverse((object) => {
		if (object.geometry) object.geometry.dispose?.();
		if (!object.material) return;
		const materials = Array.isArray(object.material) ? object.material : [object.material];
		materials.forEach((material) => {
			for (const value of Object.values(material)) {
				if (value?.isTexture) value.dispose();
			}
			material.dispose?.();
		});
	});
}

init();
