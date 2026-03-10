#!/usr/bin/env -S npx ts-node
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import type { BlenderToolInput, BlenderToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';
import { runOpenAppAction } from './actions/open-app';
import { runViewAppAction } from './actions/view-app';
import { runOpenFileAction } from './actions/open-file';
import { runViewFileAction } from './actions/view-file';
import { runDownloadAssetAction } from './actions/download-asset';
import { runNewSceneAction } from './actions/new-scene';
import { runAddPrimitiveAction } from './actions/add-primitive';
import { runAddGroundPlaneAction } from './actions/add-ground-plane';
import { runAddAglitAvatarSceneAction } from './actions/add-aglit-avatar-scene';
import { runListBlendAssetsAction } from './actions/list-blend-assets';
import { runImportBlendAssetAction } from './actions/import-blend-asset';
import { runImportMeshAction } from './actions/import-mesh';
import { runSetWorldBackgroundAction } from './actions/set-world-background';
import { runSetViewportShadingAction } from './actions/set-viewport-shading';
import { runAddLightAction } from './actions/add-light';
import { runAddLightPresetAction } from './actions/add-light-preset';
import { runRemoveMaterialFacesAction } from './actions/remove-material-faces';
import { runTransformAction } from './actions/transform';
import { runDeleteObjectAction } from './actions/delete-object';
import { runBooleanAction } from './actions/boolean';
import { runListObjectsAction } from './actions/list-objects';
import { runSaveProjectAction } from './actions/save-project';
import { runExportMeshAction } from './actions/export-mesh';

const execFileAsync = promisify(execFile);

type BlenderAction = BlenderToolInput['action'];

type NormalizedInput = BlenderToolInput & {
  action: BlenderAction;
  waitMs: number;
  overwrite: boolean;
};

const DEFAULT_APP_ID = 'org.blenderfoundation.blender';
const DEFAULT_WAIT_MS = 800;
const DEFAULT_FOREST_HDRI_URL =
  'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/forest_slope_2k.hdr';

type CommandResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
};

type CommandAttempt = {
  method: string;
  command: string;
  args: string[];
};

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const runCommandSync = (command: string, args: string[] = []): CommandResult => {
  try {
    const result = spawnSync(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      windowsHide: true,
    });
    return {
      ok: result.status === 0,
      stdout: result.stdout || '',
      stderr: result.stderr || '',
    };
  } catch (error) {
    return {
      ok: false,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
};

const hasCommand = (command: string): boolean => {
  if (process.platform === 'win32') {
    return runCommandSync('where', [command]).ok;
  }
  return runCommandSync('which', [command]).ok;
};

const safeWhich = (candidates: string[]): string | undefined => {
  for (const candidate of candidates) {
    if (!hasCommand(candidate)) continue;
    const probe =
      process.platform === 'win32'
        ? runCommandSync('where', [candidate])
        : runCommandSync('which', [candidate]);
    if (!probe.ok) continue;
    const line = probe.stdout
      .split(/\r?\n/)
      .map(value => value.trim())
      .find(Boolean);
    if (line) {
      return line;
    }
  }
  return undefined;
};

const collectWindowsBlenderCandidates = (): string[] => {
  const candidates: string[] = [];
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const userProfile = process.env.USERPROFILE || '';
  const roots = [path.join(pf, 'Blender Foundation'), path.join(pfx86, 'Blender Foundation')];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    try {
      const dirs = fs
        .readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
      for (const dir of dirs) {
        candidates.push(path.join(root, dir, 'blender.exe'));
      }
    } catch {
      // ignore directory walk failures
    }
  }
  if (userProfile) {
    candidates.push(path.join(userProfile, 'scoop', 'apps', 'blender', 'current', 'blender.exe'));
  }
  return candidates;
};

const normalizeVector = (value: unknown): { x?: number; y?: number; z?: number } | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const x = parseNumber(record.x);
  const y = parseNumber(record.y);
  const z = parseNumber(record.z);
  if (x === undefined && y === undefined && z === undefined) return undefined;
  return { x, y, z };
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open_app') as BlenderAction;
  const allowed: BlenderAction[] = [
    'open_app',
    'view_app',
    'open_file',
    'view_file',
    'new_scene',
    'add_primitive',
    'add_ground_plane',
    'add_aglit_avatar_scene',
    'list_blend_assets',
    'import_blend_asset',
    'set_world_background',
    'set_viewport_shading',
    'add_light',
    'add_light_preset',
    'remove_material_faces',
    'transform',
    'delete_object',
    'boolean',
    'list_objects',
    'import_mesh',
    'save_project',
    'export_mesh',
    'download_asset',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  return {
    action,
    appId: parseString(raw.appId),
    filePath: parseString(raw.filePath),
    outputPath: parseString(raw.outputPath),
    overwrite: parseBoolean(raw.overwrite) ?? false,
    primitive: parseString(raw.primitive) as BlenderToolInput['primitive'],
    name: parseString(raw.name),
    size: parseNumber(raw.size),
    radius: parseNumber(raw.radius),
    depth: parseNumber(raw.depth),
    groundSize: parseNumber(raw.groundSize),
    groundName: parseString(raw.groundName),
    groundColor: normalizeVector(raw.groundColor),
    location: normalizeVector(raw.location),
    rotation: normalizeVector(raw.rotation),
    scale: normalizeVector(raw.scale),
    targetName: parseString(raw.targetName),
    toolName: parseString(raw.toolName),
    booleanOperation: parseString(raw.booleanOperation) as BlenderToolInput['booleanOperation'],
    exportFormat: parseString(raw.exportFormat) as BlenderToolInput['exportFormat'],
    importFormat: parseString(raw.importFormat) as BlenderToolInput['importFormat'],
    downloadUrl: parseString(raw.downloadUrl),
    downloadPath: parseString(raw.downloadPath),
    assetPath: parseString(raw.assetPath),
    assetType: parseString(raw.assetType) as BlenderToolInput['assetType'],
    assetName: parseString(raw.assetName),
    assetNames: Array.isArray(raw.assetNames)
      ? raw.assetNames.filter((name): name is string => typeof name === 'string')
      : undefined,
    materialName: parseString(raw.materialName),
    materialNames: Array.isArray(raw.materialNames)
      ? raw.materialNames.filter((name): name is string => typeof name === 'string')
      : undefined,
    link: parseBoolean(raw.link) ?? false,
    backgroundColor: normalizeVector(raw.backgroundColor),
    backgroundStrength: parseNumber(raw.backgroundStrength),
    hdriPath: parseString(raw.hdriPath),
    shadingType: parseString(raw.shadingType) as BlenderToolInput['shadingType'],
    lightType: parseString(raw.lightType) as BlenderToolInput['lightType'],
    lightName: parseString(raw.lightName),
    lightEnergy: parseNumber(raw.lightEnergy),
    lightSize: parseNumber(raw.lightSize),
    lightColor: normalizeVector(raw.lightColor),
    lightLocation: normalizeVector(raw.lightLocation),
    lightRotation: normalizeVector(raw.lightRotation),
    lightPreset: parseString(raw.lightPreset) as BlenderToolInput['lightPreset'],
    avatarPath: parseString(raw.avatarPath),
    hdriUrl: parseString(raw.hdriUrl),
    lineRangeStart: parseNumber(raw.lineRangeStart),
    lineRangeEnd: parseNumber(raw.lineRangeEnd),
    waitMs: parseNumber(raw.waitMs) ?? DEFAULT_WAIT_MS,
  };
};

const randomGrassColor = (): { x: number; y: number; z: number } => ({
  x: 0.12 + Math.random() * 0.12,
  y: 0.45 + Math.random() * 0.35,
  z: 0.12 + Math.random() * 0.12,
});

const resolveRepoRoot = (): string => {
  let current = process.cwd();
  for (let i = 0; i < 8; i += 1) {
    const candidate = path.join(current, 'package.json');
    if (fs.existsSync(candidate)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(candidate, 'utf-8'));
        if (pkg?.workspaces || pkg?.name?.includes('aglit')) {
          return current;
        }
      } catch {
        // keep searching upward
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
};

const resolveDefaultAvatarPath = (): string => {
  const repoRoot = resolveRepoRoot();
  return path.join(repoRoot, 'packages', 'desktop-app', 'public', 'models', 'aglit.vrm');
};

const resolveHdriPath = async (input: NormalizedInput): Promise<string> => {
  if (input.hdriPath) return input.hdriPath;
  const url = input.hdriUrl || DEFAULT_FOREST_HDRI_URL;
  return downloadAsset({ ...input, downloadUrl: url, outputPath: input.downloadPath });
};

const resolveBlenderExecutable = (): string | undefined => {
  const envPath = parseString(process.env.BLENDER_PATH);
  if (envPath && fs.existsSync(envPath)) return envPath;

  if (process.platform === 'win32') {
    const candidates = collectWindowsBlenderCandidates();
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return safeWhich(['blender.exe', 'blender']);
  }

  if (process.platform === 'darwin') {
    const macPath = '/Applications/Blender.app/Contents/MacOS/Blender';
    if (fs.existsSync(macPath)) return macPath;
  }

  return safeWhich(['blender']);
};

const installBlenderBinary = (): { installed: boolean; attempts: string[] } => {
  if (resolveBlenderExecutable()) {
    return { installed: true, attempts: [] };
  }

  const commands: CommandAttempt[] = [];
  if (process.platform === 'win32') {
    if (hasCommand('winget')) {
      commands.push({
        method: 'winget',
        command: 'winget',
        args: [
          'install',
          '--id',
          'BlenderFoundation.Blender',
          '--exact',
          '--accept-source-agreements',
          '--accept-package-agreements',
          '--silent',
        ],
      });
    }
    if (hasCommand('choco')) {
      commands.push({
        method: 'choco',
        command: 'choco',
        args: ['install', 'blender', '-y'],
      });
    }
    if (hasCommand('scoop')) {
      commands.push({
        method: 'scoop',
        command: 'scoop',
        args: ['install', 'blender'],
      });
    }
  } else if (process.platform === 'darwin') {
    if (hasCommand('brew')) {
      commands.push({
        method: 'brew',
        command: 'brew',
        args: ['install', '--cask', 'blender'],
      });
    }
  } else {
    if (hasCommand('flatpak')) {
      commands.push({
        method: 'flatpak',
        command: 'flatpak',
        args: ['install', '-y', 'flathub', 'org.blender.Blender'],
      });
    }
    if (hasCommand('apt-get')) {
      commands.push({
        method: 'apt-get',
        command: 'apt-get',
        args: ['install', '-y', 'blender'],
      });
    }
    if (hasCommand('dnf')) {
      commands.push({
        method: 'dnf',
        command: 'dnf',
        args: ['install', '-y', 'blender'],
      });
    }
    if (hasCommand('pacman')) {
      commands.push({
        method: 'pacman',
        command: 'pacman',
        args: ['-S', '--noconfirm', 'blender'],
      });
    }
  }

  const attempts: string[] = [];
  for (const attempt of commands) {
    attempts.push(attempt.method);
    const result = runCommandSync(attempt.command, attempt.args);
    if (!result.ok) continue;
    if (resolveBlenderExecutable()) {
      return { installed: true, attempts };
    }
  }

  return { installed: false, attempts };
};

const ensureBlenderExecutable = (): {
  executablePath: string;
  installedNow: boolean;
  attempts: string[];
} => {
  const existing = resolveBlenderExecutable();
  if (existing) {
    return { executablePath: existing, installedNow: false, attempts: [] };
  }

  const install = installBlenderBinary();
  const resolved = resolveBlenderExecutable();
  if (resolved) {
    return {
      executablePath: resolved,
      installedNow: install.installed,
      attempts: install.attempts,
    };
  }

  const attempted = install.attempts.length > 0 ? install.attempts.join(', ') : 'none';
  throw new Error(
    `Blender is not installed and auto-install did not complete (attempted: ${attempted}).`
  );
};

const buildOpenCommand = (
  filePath: string,
  blenderExecutable: string
): { command: string; args: string[] } => {
  return { command: blenderExecutable, args: [filePath] };
};

const ensureFileExists = (filePath: string): void => {
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }
};

const resolveDownloadPath = (input: NormalizedInput): string => {
  if (input.downloadPath) return input.downloadPath;
  if (input.outputPath) return input.outputPath;
  if (!input.downloadUrl) {
    throw new Error('download_asset requires downloadUrl.');
  }
  const url = new URL(input.downloadUrl);
  const fileName = path.basename(url.pathname) || 'asset';
  return path.join(os.tmpdir(), fileName);
};

const downloadAsset = async (input: NormalizedInput): Promise<string> => {
  if (!input.downloadUrl) {
    throw new Error('download_asset requires downloadUrl.');
  }
  const outputPath = resolveDownloadPath(input);
  const response = await fetch(input.downloadUrl);
  if (!response.ok) {
    throw new Error(`Failed to download asset (${response.status}): ${input.downloadUrl}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, buffer);
  return outputPath;
};

const runBlenderScript = async (
  input: NormalizedInput
): Promise<{
  objects: string[];
  outputPath?: string;
  exportPath?: string;
  message?: string;
  assets?: BlenderToolOutput['assets'];
}> => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-blender-'));
  const paramsPath = path.join(tempDir, 'params.json');
  const resultPath = path.join(tempDir, 'result.json');
  const scriptPath = path.join(tempDir, 'run.py');

  const params = {
    action: input.action,
    filePath: input.filePath,
    outputPath: input.outputPath,
    overwrite: input.overwrite,
    primitive: input.primitive,
    name: input.name,
    size: input.size,
    radius: input.radius,
    depth: input.depth,
    groundSize: input.groundSize,
    groundName: input.groundName,
    groundColor: input.groundColor,
    location: input.location,
    rotation: input.rotation,
    scale: input.scale,
    targetName: input.targetName,
    toolName: input.toolName,
    booleanOperation: input.booleanOperation,
    exportFormat: input.exportFormat,
    importFormat: input.importFormat,
    assetPath: input.assetPath,
    assetType: input.assetType,
    assetName: input.assetName,
    assetNames: input.assetNames,
    link: input.link,
    materialName: input.materialName,
    materialNames: input.materialNames,
    avatarPath: input.avatarPath,
    backgroundColor: input.backgroundColor,
    backgroundStrength: input.backgroundStrength,
    hdriPath: input.hdriPath,
    shadingType: input.shadingType,
    lightType: input.lightType,
    lightName: input.lightName,
    lightEnergy: input.lightEnergy,
    lightSize: input.lightSize,
    lightColor: input.lightColor,
    lightLocation: input.lightLocation,
    lightRotation: input.lightRotation,
    lightPreset: input.lightPreset,
  };

  fs.writeFileSync(paramsPath, `${JSON.stringify(params, null, 2)}\n`, 'utf-8');

  const script = `import bpy\nimport json\nimport math\nimport sys\nimport bmesh\n\n
def read_args():\n    if '--' in sys.argv:\n        idx = sys.argv.index('--')\n        params_path = sys.argv[idx + 1] if idx + 1 < len(sys.argv) else None\n        result_path = sys.argv[idx + 2] if idx + 2 < len(sys.argv) else None\n        return params_path, result_path\n    return None, None\n\nparams_path, result_path = read_args()\nif not params_path:\n    raise RuntimeError('Missing params path.')\n\nwith open(params_path, 'r') as f:\n    params = json.load(f)\n\ndef radians(value):\n    return math.radians(value) if value is not None else None\n\nfile_path = params.get('filePath')\nif file_path:\n    bpy.ops.wm.open_mainfile(filepath=file_path)\nelse:\n    bpy.ops.wm.read_homefile(use_empty=True)\n\naction = params.get('action')\nobjects_before = [obj.name for obj in bpy.data.objects if obj.type == 'MESH']\n\ndef get_obj(name):\n    if not name:\n        return None\n    return bpy.data.objects.get(name)\n\ndef apply_transform(obj, location=None, rotation=None, scale=None):\n    if location:\n        obj.location = (location.get('x') or 0.0, location.get('y') or 0.0, location.get('z') or 0.0)\n    if rotation:\n        obj.rotation_mode = 'XYZ'\n        rx = radians(rotation.get('x') or 0.0)\n        ry = radians(rotation.get('y') or 0.0)\n        rz = radians(rotation.get('z') or 0.0)\n        obj.rotation_euler = (rx, ry, rz)\n    if scale:\n        obj.scale = (scale.get('x') or 1.0, scale.get('y') or 1.0, scale.get('z') or 1.0)\n\ndef add_primitive():\n    prim = params.get('primitive')\n    name = params.get('name')\n    size = params.get('size') or 2.0\n    radius = params.get('radius') or 1.0\n    depth = params.get('depth') or 2.0\n    location = params.get('location') or {}\n    loc = (location.get('x') or 0.0, location.get('y') or 0.0, location.get('z') or 0.0)\n    if prim == 'cube':\n        bpy.ops.mesh.primitive_cube_add(size=size, location=loc)\n    elif prim == 'sphere':\n        bpy.ops.mesh.primitive_uv_sphere_add(radius=radius or size / 2.0, location=loc)\n    elif prim == 'cylinder':\n        bpy.ops.mesh.primitive_cylinder_add(radius=radius or size / 2.0, depth=depth, location=loc)\n    elif prim == 'cone':\n        bpy.ops.mesh.primitive_cone_add(radius1=radius or size / 2.0, depth=depth, location=loc)\n    elif prim == 'plane':\n        bpy.ops.mesh.primitive_plane_add(size=size, location=loc)\n    elif prim == 'torus':\n        bpy.ops.mesh.primitive_torus_add(major_radius=radius or size, minor_radius=(radius or size) * 0.25, location=loc)\n    else:\n        raise RuntimeError(f'Unsupported primitive: {prim}')\n    obj = bpy.context.active_object\n    if obj and name:\n        obj.name = name\n\ndef add_ground_plane():\n    size = params.get('groundSize') or 20.0\n    name = params.get('groundName') or 'Ground'\n    color = params.get('groundColor') or {}\n    bpy.ops.mesh.primitive_plane_add(size=size, location=(0.0, 0.0, 0.0))\n    obj = bpy.context.active_object\n    if obj:\n        obj.name = name\n        mat = bpy.data.materials.new(name=f'{name}_Mat')\n        mat.use_nodes = True\n        bsdf = mat.node_tree.nodes.get('Principled BSDF')\n        if bsdf:\n            bsdf.inputs['Base Color'].default_value = (\n                color.get('x') or 0.12,\n                color.get('y') or 0.5,\n                color.get('z') or 0.12,\n                1.0,\n            )\n        obj.data.materials.clear()\n        obj.data.materials.append(mat)\n\ndef set_viewport_shading():\n    shade = (params.get('shadingType') or 'RENDERED').upper()\n    for screen in bpy.data.screens:\n        for area in screen.areas:\n            if area.type == 'VIEW_3D':\n                area.spaces[0].shading.type = shade\n\ndef remove_faces_by_material(obj, material_names):\n    if not obj or obj.type != 'MESH':\n        return 0\n    name_set = set(material_names or [])\n    if not name_set:\n        return 0\n    target_indices = set()\n    for idx, slot in enumerate(obj.material_slots):\n        if slot.material and slot.material.name in name_set:\n            target_indices.add(idx)\n    if not target_indices:\n        return 0\n    mesh = obj.data\n    bm = bmesh.new()\n    bm.from_mesh(mesh)\n    faces_to_remove = [f for f in bm.faces if f.material_index in target_indices]\n    for face in faces_to_remove:\n        bm.faces.remove(face)\n    bm.to_mesh(mesh)\n    bm.free()\n    return len(faces_to_remove)\n\ndef apply_boolean():\n    target = get_obj(params.get('targetName'))\n    tool = get_obj(params.get('toolName'))\n    operation = params.get('booleanOperation') or 'union'\n    if not target or not tool:\n        raise RuntimeError('Boolean requires targetName and toolName.')\n    modifier = target.modifiers.new(name='Boolean', type='BOOLEAN')\n    modifier.operation = operation.upper()\n    modifier.object = tool\n    bpy.context.view_layer.objects.active = target\n    bpy.ops.object.modifier_apply(modifier=modifier.name)\n
def list_blend_assets(asset_path):\n    with bpy.data.libraries.load(asset_path, link=True) as (data_from, _data_to):\n        return {\n            'objects': list(data_from.objects),\n            'collections': list(data_from.collections),\n            'materials': list(data_from.materials),\n        }\n\ndef import_blend_asset(asset_path, asset_type, asset_names, link):\n    with bpy.data.libraries.load(asset_path, link=link) as (data_from, data_to):\n        if asset_type == 'collection':\n            data_to.collections = [name for name in asset_names if name in data_from.collections]\n        elif asset_type == 'material':\n            data_to.materials = [name for name in asset_names if name in data_from.materials]\n        else:\n            data_to.objects = [name for name in asset_names if name in data_from.objects]\n    if asset_type == 'collection':\n        for collection in data_to.collections:\n            if collection:\n                bpy.context.scene.collection.children.link(collection)\n    elif asset_type == 'object':\n        for obj in data_to.objects:\n            if obj:\n                bpy.context.scene.collection.objects.link(obj)\n\ndef set_world_background(color=None, strength=None, hdri_path=None):\n    world = bpy.context.scene.world\n    if world is None:\n        world = bpy.data.worlds.new('World')\n        bpy.context.scene.world = world\n    world.use_nodes = True\n    nodes = world.node_tree.nodes\n    links = world.node_tree.links\n    nodes.clear()\n    output = nodes.new(type='ShaderNodeOutputWorld')\n    background = nodes.new(type='ShaderNodeBackground')\n    background.inputs['Strength'].default_value = strength if strength is not None else 1.0\n    if hdri_path:\n        env = nodes.new(type='ShaderNodeTexEnvironment')\n        env.image = bpy.data.images.load(hdri_path)\n        links.new(env.outputs['Color'], background.inputs['Color'])\n    else:\n        if color:\n            background.inputs['Color'].default_value = (color.get('x') or 0.0, color.get('y') or 0.0, color.get('z') or 0.0, 1.0)\n    links.new(background.outputs['Background'], output.inputs['Surface'])\n
def add_camera_for_objects(objects, lens=50.0, margin=1.2):\n    if not objects:\n        return\n    cam_data = bpy.data.cameras.new('SceneCamera')\n    cam = bpy.data.objects.new('SceneCamera', cam_data)\n    bpy.context.scene.collection.objects.link(cam)\n    bpy.context.scene.camera = cam\n    cam_data.lens = lens\n    bbox_min = None\n    bbox_max = None\n    for obj in objects:\n        for corner in obj.bound_box:\n            world_corner = obj.matrix_world @ Vector(corner)\n            if bbox_min is None:\n                bbox_min = world_corner.copy()\n                bbox_max = world_corner.copy()\n            else:\n                bbox_min.x = min(bbox_min.x, world_corner.x)\n                bbox_min.y = min(bbox_min.y, world_corner.y)\n                bbox_min.z = min(bbox_min.z, world_corner.z)\n                bbox_max.x = max(bbox_max.x, world_corner.x)\n                bbox_max.y = max(bbox_max.y, world_corner.y)\n                bbox_max.z = max(bbox_max.z, world_corner.z)\n    center = (bbox_min + bbox_max) * 0.5\n    size = bbox_max - bbox_min\n    max_dim = max(size.x, size.y, size.z)\n    cam_data.angle = math.radians(50.0)\n    distance = (max_dim / (2.0 * math.tan(cam_data.angle / 2.0))) * margin\n    cam.location = (center.x, center.y - distance, center.z + max_dim * 0.25)\n    direction = Vector(center) - cam.location\n    cam.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()\n    cam_data.clip_end = max(100.0, distance * 4.0)\n\ndef add_light(light_type, name=None, location=None, rotation=None, energy=None, color=None, size=None):\n    light_data = bpy.data.lights.new(name=name or 'Light', type=light_type)\n    if energy is not None:\n        light_data.energy = energy\n    if color:\n        light_data.color = (color.get('x') or 1.0, color.get('y') or 1.0, color.get('z') or 1.0)\n    if light_type == 'AREA' and size is not None:\n        light_data.size = size\n    light_obj = bpy.data.objects.new(name or 'Light', light_data)\n    bpy.context.scene.collection.objects.link(light_obj)\n    if location:\n        light_obj.location = (location.get('x') or 0.0, location.get('y') or 0.0, location.get('z') or 0.0)\n    if rotation:\n        light_obj.rotation_mode = 'XYZ'\n        light_obj.rotation_euler = (radians(rotation.get('x') or 0.0), radians(rotation.get('y') or 0.0), radians(rotation.get('z') or 0.0))\n\ndef add_light_preset(preset_name):\n    if preset_name == 'three_point':\n        add_light('AREA', 'KeyLight', {'x': 3.0, 'y': -3.0, 'z': 4.0}, {'x': 45.0, 'y': 0.0, 'z': 45.0}, 1000.0, {'x': 1.0, 'y': 0.95, 'z': 0.9}, 2.0)\n        add_light('AREA', 'FillLight', {'x': -3.0, 'y': -3.0, 'z': 2.5}, {'x': 45.0, 'y': 0.0, 'z': -45.0}, 400.0, {'x': 0.9, 'y': 0.95, 'z': 1.0}, 2.0)\n        add_light('AREA', 'RimLight', {'x': 0.0, 'y': 3.5, 'z': 4.0}, {'x': 45.0, 'y': 0.0, 'z': 180.0}, 600.0, {'x': 1.0, 'y': 1.0, 'z': 1.0}, 2.0)\n    else:\n        raise RuntimeError('Unknown light preset.')\n\nmessage = None\nassets = None\n\nif action == 'new_scene':\n    bpy.ops.wm.read_homefile(use_empty=True)\nelif action == 'add_primitive':\n    add_primitive()\nelif action == 'add_ground_plane':\n    add_ground_plane()\n    message = 'Added ground plane.'\nelif action == 'set_viewport_shading':\n    set_viewport_shading()\n    message = 'Updated viewport shading.'\nelif action == 'list_blend_assets':\n    asset_path = params.get('assetPath')\n    if not asset_path:\n        raise RuntimeError('list_blend_assets requires assetPath.')\n    assets = list_blend_assets(asset_path)\nelif action == 'import_blend_asset':\n    asset_path = params.get('assetPath')\n    asset_type = params.get('assetType') or 'object'\n    asset_names = params.get('assetNames') or []\n    if params.get('assetName'):\n        asset_names = [params.get('assetName')]\n    if not asset_path or not asset_names:\n        raise RuntimeError('import_blend_asset requires assetPath and assetName(s).')\n    import_blend_asset(asset_path, asset_type, asset_names, params.get('link') or False)\n    message = 'Imported blend asset.'\nelif action == 'set_world_background':\n    set_world_background(params.get('backgroundColor'), params.get('backgroundStrength'), params.get('hdriPath'))\n    message = 'Updated world background.'\nelif action == 'add_light':\n    light_type = (params.get('lightType') or 'AREA').upper()\n    add_light(light_type, params.get('lightName'), params.get('lightLocation'), params.get('lightRotation'), params.get('lightEnergy'), params.get('lightColor'), params.get('lightSize'))\n    message = 'Added light.'\nelif action == 'add_light_preset':\n    preset = params.get('lightPreset') or 'three_point'\n    add_light_preset(preset)\n    message = 'Added light preset.'\nelif action == 'remove_material_faces':\n    names = params.get('materialNames') or []\n    if params.get('materialName'):\n        names = [params.get('materialName')]\n    if not names:\n        raise RuntimeError('remove_material_faces requires materialName(s).')\n    target = params.get('targetName')\n    removed = 0\n    if target:\n        removed = remove_faces_by_material(get_obj(target), names)\n    else:\n        for obj in bpy.data.objects:\n            if obj.type == 'MESH':\n                removed += remove_faces_by_material(obj, names)\n    message = f'Removed {removed} faces.'\nelif action == 'add_aglit_avatar_scene':\n    avatar_path = params.get('avatarPath')\n    if not avatar_path:\n        raise RuntimeError('add_aglit_avatar_scene requires avatarPath.')\n    bpy.ops.import_scene.gltf(filepath=avatar_path)\n    add_ground_plane()\n    set_world_background(params.get('backgroundColor'), params.get('backgroundStrength'), params.get('hdriPath'))\n    add_light_preset('three_point')\n    set_viewport_shading()\n    mesh_objects = [obj for obj in bpy.data.objects if obj.type == 'MESH']\n    add_camera_for_objects(mesh_objects)\n    message = 'Added Aglit avatar scene.'\nelif action == 'import_mesh':\n    import_path = params.get('filePath')\n    if not import_path:\n        raise RuntimeError('import_mesh requires filePath.')\n    import_format = (params.get('importFormat') or '').lower()\n    path_lower = import_path.lower()\n    if import_format == 'stl' or path_lower.endswith('.stl'):\n        bpy.ops.import_mesh.stl(filepath=import_path)\n    elif import_format == 'obj' or path_lower.endswith('.obj'):\n        bpy.ops.import_scene.obj(filepath=import_path)\n    elif import_format == 'glb' or path_lower.endswith('.glb'):\n        bpy.ops.import_scene.gltf(filepath=import_path)\n    else:\n        raise RuntimeError('Unsupported import format. Use stl, obj, or glb.')\nelif action == 'transform':\n    target = get_obj(params.get('targetName'))\n    if not target:\n        raise RuntimeError('transform requires targetName.')\n    apply_transform(target, params.get('location'), params.get('rotation'), params.get('scale'))\nelif action == 'delete_object':\n    target = get_obj(params.get('targetName'))\n    if not target:\n        raise RuntimeError('delete_object requires targetName.')\n    bpy.data.objects.remove(target, do_unlink=True)\nelif action == 'boolean':\n    apply_boolean()\nelif action == 'list_objects':\n    pass\nelif action in ('save_project', 'export_mesh'):\n    pass\nelse:\n    raise RuntimeError(f'Unsupported action for bpy: {action}')\n\nobjects_after = [obj.name for obj in bpy.data.objects if obj.type == 'MESH']\noutput_path = params.get('outputPath')\nexport_path = None\n\nif action == 'save_project':\n    if not output_path:\n        raise RuntimeError('save_project requires outputPath.')\n    bpy.ops.wm.save_as_mainfile(filepath=output_path)\n    message = 'Saved blend file.'\nelif action == 'export_mesh':\n    if not output_path:\n        raise RuntimeError('export_mesh requires outputPath.')\n    export_format = (params.get('exportFormat') or '').lower()\n    if export_format == 'stl' or output_path.lower().endswith('.stl'):\n        bpy.ops.export_mesh.stl(filepath=output_path)\n    elif export_format == 'obj' or output_path.lower().endswith('.obj'):\n        bpy.ops.export_scene.obj(filepath=output_path, use_selection=False)\n    elif export_format == 'glb' or output_path.lower().endswith('.glb'):\n        bpy.ops.export_scene.gltf(filepath=output_path, export_format='GLB')\n    else:\n        raise RuntimeError('Unsupported export format. Use stl, obj, or glb.')\n    export_path = output_path\n    message = 'Exported mesh.'\nelse:\n    if output_path:\n        bpy.ops.wm.save_as_mainfile(filepath=output_path)\n        if message is None:\n            message = 'Saved blend file.'\n    elif file_path and params.get('overwrite'):\n        bpy.ops.wm.save_as_mainfile(filepath=file_path)\n        if message is None:\n            message = 'Overwrote input blend file.'\n\nresult = {\n    'objectsBefore': objects_before,\n    'objectsAfter': objects_after,\n    'outputPath': output_path if output_path else None,\n    'exportPath': export_path,\n    'message': message,\n    'assets': assets\n}\n\nif result_path:\n    with open(result_path, 'w') as f:\n        json.dump(result, f)\nelse:\n    print(json.dumps(result))\n`;

  fs.writeFileSync(scriptPath, script, 'utf-8');

  const { executablePath: blenderBin } = ensureBlenderExecutable();
  const args = ['--background', '--python', scriptPath, '--', paramsPath, resultPath];
  try {
    await execFileAsync(blenderBin, args, { timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  } catch (error: any) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr : '';
    const stdout = typeof error?.stdout === 'string' ? error.stdout : '';
    const details = [stderr, stdout].filter(Boolean).join('\n').trim();
    throw new Error(`Blender script execution failed.${details ? `\n${details}` : ''}`);
  }

  if (!fs.existsSync(resultPath)) {
    throw new Error('Blender script did not write a result payload.');
  }

  const resultRaw = fs.readFileSync(resultPath, 'utf-8');
  const result = JSON.parse(resultRaw) as {
    objectsBefore?: string[];
    objectsAfter?: string[];
    outputPath?: string | null;
    exportPath?: string | null;
    message?: string | null;
    assets?: BlenderToolOutput['assets'];
  };

  return {
    objects: result.objectsAfter || [],
    outputPath: result.outputPath || undefined,
    exportPath: result.exportPath || undefined,
    message: result.message || undefined,
    assets: result.assets,
  };
};

const openApp = async (input: NormalizedInput): Promise<{ appId: string; windowId?: string }> => {
  const { executablePath } = ensureBlenderExecutable();
  const appId = input.appId || (process.platform === 'win32' ? executablePath : DEFAULT_APP_ID);
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'open', appId },
    reason: 'Open Blender app',
  });
  const result = unwrapToolResult(response) || {};
  if (input.waitMs) {
    await sleep(input.waitMs);
  }
  return { appId, windowId: result.windowId };
};

const viewApp = async (
  input: NormalizedInput
): Promise<{ appId: string; view?: BlenderToolOutput['view'] }> => {
  const { executablePath } = ensureBlenderExecutable();
  const appId = input.appId || (process.platform === 'win32' ? executablePath : DEFAULT_APP_ID);
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason: 'View Blender app',
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || null;
  return {
    appId,
    view: {
      indexPath: vision?.indexPath,
      indexUri: vision?.indexUri,
      windowId: window?.windowId || viewResult.windowId,
    },
  };
};

const openFileInApp = async (
  input: NormalizedInput
): Promise<{ appId: string; message: string }> => {
  const { executablePath } = ensureBlenderExecutable();
  const appId = input.appId || (process.platform === 'win32' ? executablePath : DEFAULT_APP_ID);
  if (!input.filePath) {
    throw new Error('open_file requires filePath.');
  }
  ensureFileExists(input.filePath);

  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'open', appId },
    reason: 'Open Blender app',
  });

  const openCmd = buildOpenCommand(input.filePath, executablePath);
  await execFileAsync(openCmd.command, openCmd.args, { timeout: 15000, maxBuffer: 1024 * 1024 });

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  return { appId, message: `Opened file in Blender: ${input.filePath}` };
};

const viewFile = async (input: NormalizedInput): Promise<BlenderToolOutput['fileView']> => {
  if (!input.filePath) {
    throw new Error('view_file requires filePath.');
  }

  const response = await runTool({
    toolName: 'p1_file',
    args: {
      action: 'view',
      file_path: input.filePath,
      ...(input.lineRangeStart !== undefined ? { line_range_start: input.lineRangeStart } : {}),
      ...(input.lineRangeEnd !== undefined ? { line_range_end: input.lineRangeEnd } : {}),
    },
    reason: 'View Blender file',
  });

  return unwrapToolResult(response) || {};
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  if (input.action === 'open_app') await runOpenAppAction();
  if (input.action === 'view_app') await runViewAppAction();
  if (input.action === 'open_file') await runOpenFileAction();
  if (input.action === 'view_file') await runViewFileAction();
  if (input.action === 'download_asset') await runDownloadAssetAction();
  if (input.action === 'new_scene') await runNewSceneAction();
  if (input.action === 'add_primitive') await runAddPrimitiveAction();
  if (input.action === 'add_ground_plane') await runAddGroundPlaneAction();
  if (input.action === 'add_aglit_avatar_scene') await runAddAglitAvatarSceneAction();
  if (input.action === 'list_blend_assets') await runListBlendAssetsAction();
  if (input.action === 'import_blend_asset') await runImportBlendAssetAction();
  if (input.action === 'import_mesh') await runImportMeshAction();
  if (input.action === 'set_world_background') await runSetWorldBackgroundAction();
  if (input.action === 'set_viewport_shading') await runSetViewportShadingAction();
  if (input.action === 'add_light') await runAddLightAction();
  if (input.action === 'add_light_preset') await runAddLightPresetAction();
  if (input.action === 'remove_material_faces') await runRemoveMaterialFacesAction();
  if (input.action === 'transform') await runTransformAction();
  if (input.action === 'delete_object') await runDeleteObjectAction();
  if (input.action === 'boolean') await runBooleanAction();
  if (input.action === 'list_objects') await runListObjectsAction();
  if (input.action === 'save_project') await runSaveProjectAction();
  if (input.action === 'export_mesh') await runExportMeshAction();

  const output: BlenderToolOutput = {
    success: true,
    action: input.action,
  };

  try {
    if (input.action === 'open_app') {
      const result = await openApp(input);
      output.appId = result.appId;
      output.windowId = result.windowId;
    } else if (input.action === 'view_app') {
      const result = await viewApp(input);
      output.appId = result.appId;
      output.view = result.view;
    } else if (input.action === 'download_asset') {
      const downloadPath = await downloadAsset(input);
      output.outputPath = downloadPath;
      output.downloadPath = downloadPath;
      output.message = `Downloaded asset to ${downloadPath}`;
    } else if (input.action === 'open_file') {
      const result = await openFileInApp(input);
      output.appId = result.appId;
      output.filePath = input.filePath;
      output.message = result.message;
    } else if (input.action === 'view_file') {
      output.filePath = input.filePath;
      output.fileView = await viewFile(input);
    } else if (input.action === 'add_aglit_avatar_scene') {
      const avatarPath = input.avatarPath || resolveDefaultAvatarPath();
      ensureFileExists(avatarPath);
      const wantsHdri = Boolean(input.hdriPath || input.hdriUrl);
      const backgroundColor = input.backgroundColor ?? (wantsHdri ? undefined : randomGrassColor());
      const hdriPath = wantsHdri ? await resolveHdriPath(input) : undefined;
      const groundColor = input.groundColor ?? randomGrassColor();
      const shadingType = input.shadingType ?? 'MATERIAL';
      const result = await runBlenderScript({
        ...input,
        avatarPath,
        hdriPath,
        backgroundColor,
        groundColor,
        shadingType,
        backgroundStrength: input.backgroundStrength ?? 1.0,
      });
      output.filePath = input.filePath;
      output.outputPath = result.outputPath;
      output.exportPath = result.exportPath;
      output.objects = result.objects;
      output.assets = result.assets;
      output.message = result.message;
    } else {
      const result = await runBlenderScript(input);
      output.filePath = input.filePath;
      output.outputPath = result.outputPath;
      output.exportPath = result.exportPath;
      output.objects = result.objects;
      output.assets = result.assets;
      output.message = result.message;
    }
  } catch (error) {
    output.success = false;
    output.error = error instanceof Error ? error.message : String(error);
  }

  console.log(JSON.stringify(output, null, 2));
  process.exit(output.success ? 0 : 1);
};

run().catch(error => {
  console.error('Blender tool failed:', error);
  process.exit(1);
});
