import argparse
import math
import os
import sys

import bpy
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view


def parse_args():
    if "--" not in sys.argv:
        raise RuntimeError("Expected Blender args after --")
    idx = sys.argv.index("--")
    argv = sys.argv[idx + 1 :]

    p = argparse.ArgumentParser()
    p.add_argument("--glb", required=True, help="Path to input GLB")
    p.add_argument("--ref", required=True, help="Path to reference PNG")
    p.add_argument("--outdir", required=True, help="Directory for baked PNGs")
    p.add_argument(
        "--materials",
        default="Face_00_SKIN,Hair_00_HAIR,Tops_01_CLOTH",
        help="Comma-separated regexes to match material names",
    )
    p.add_argument("--res-scale", type=float, default=1.0, help="Scale baked texture resolution")
    p.add_argument("--strength", type=float, default=0.85, help="Blend strength of projection over original")
    p.add_argument("--engine", default="CYCLES", choices=["CYCLES"], help="Render engine for baking")
    return p.parse_args(argv)


def ensure_world():
    scene = bpy.context.scene
    if scene.world is None:
        scene.world = bpy.data.worlds.new("World")
    w = scene.world
    w.use_nodes = True
    bg = w.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.95, 0.96, 1.0, 1.0)
        bg.inputs[1].default_value = 1.0


def compute_scene_bounds():
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("No mesh objects after import")

    mins = Vector((1e9, 1e9, 1e9))
    maxs = Vector((-1e9, -1e9, -1e9))
    for obj in meshes:
        for c in obj.bound_box:
            p = obj.matrix_world @ Vector(c)
            mins.x = min(mins.x, p.x)
            mins.y = min(mins.y, p.y)
            mins.z = min(mins.z, p.z)
            maxs.x = max(maxs.x, p.x)
            maxs.y = max(maxs.y, p.y)
            maxs.z = max(maxs.z, p.z)
    center = (mins + maxs) * 0.5
    size = max(maxs.x - mins.x, maxs.y - mins.y, maxs.z - mins.z)
    return center, size


def setup_camera(center, size):
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new("BakeCamera")
    cam = bpy.data.objects.new("BakeCamera", cam_data)
    scene.collection.objects.link(cam)

    # 1:1 portrait-ish framing of head+upper torso
    cam.location = (center.x, center.y + size * 1.55, center.z + size * 0.35)
    cam.rotation_euler = (math.radians(90), 0.0, math.radians(180))

    scene.camera = cam
    return cam


def setup_lights(center, size):
    scene = bpy.context.scene
    for name, energy, loc in [
        ("KeyLight", 1200, (center.x - size * 0.8, center.y + size * 0.7, center.z + size * 1.2)),
        ("FillLight", 450, (center.x + size * 0.7, center.y + size * 0.85, center.z + size * 0.9)),
        ("RimLight", 250, (center.x, center.y - size * 0.85, center.z + size * 1.1)),
    ]:
        l = bpy.data.lights.new(name=name, type="AREA")
        l.energy = energy
        o = bpy.data.objects.new(name=name, object_data=l)
        o.location = loc
        scene.collection.objects.link(o)


def find_basecolor_image_node(mat):
    nt = mat.node_tree
    if not nt:
        return None, None

    principled = None
    for n in nt.nodes:
        if n.type == "BSDF_PRINCIPLED":
            principled = n
            break
    if not principled:
        return None, None

    base_input = principled.inputs.get("Base Color")
    if not base_input or not base_input.is_linked:
        return None, principled

    from_node = base_input.links[0].from_node
    if from_node and from_node.type == "TEX_IMAGE" and from_node.image:
        return from_node, principled
    return None, principled


def make_projection_mix_nodes(mat, ref_image, orig_image, strength):
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)

    emit = nt.nodes.new("ShaderNodeEmission")
    emit.location = (400, 0)
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])

    mix = nt.nodes.new("ShaderNodeMixRGB")
    mix.blend_type = "MIX"
    mix.inputs["Fac"].default_value = strength
    mix.location = (200, 0)
    nt.links.new(mix.outputs["Color"], emit.inputs["Color"])

    # Original texture color (keeps UV layout shading details if the input is already textured).
    # If we don't have an original image, use a neutral color instead of leaving a TexImage empty
    # (empty image nodes evaluate to "missing texture" magenta).
    orig_tex = None
    orig_color = None
    if orig_image is not None:
        orig_tex = nt.nodes.new("ShaderNodeTexImage")
        orig_tex.location = (-300, -150)
        orig_tex.image = orig_image
    else:
        orig_color = nt.nodes.new("ShaderNodeRGB")
        orig_color.outputs["Color"].default_value = (0.5, 0.5, 0.5, 1.0)
        orig_color.location = (-300, -150)

    # Projected reference image via a camera-projected UV map.
    proj_tex = nt.nodes.new("ShaderNodeTexImage")
    proj_tex.location = (-300, 150)
    proj_tex.image = ref_image
    proj_tex.extension = "EXTEND"
    proj_tex.interpolation = "Cubic"

    uvmap = nt.nodes.new("ShaderNodeUVMap")
    uvmap.location = (-600, 150)
    uvmap.uv_map = "UV_PROJ"
    nt.links.new(uvmap.outputs["UV"], proj_tex.inputs["Vector"])

    # Use backfacing mask to limit projection to front-facing geometry.
    # Use Math nodes (floats) to avoid implicit color->float conversions that can zero-out the factor.
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    geom.location = (-600, 0)

    one_minus = nt.nodes.new("ShaderNodeMath")
    one_minus.operation = "SUBTRACT"
    one_minus.inputs[0].default_value = 1.0
    one_minus.location = (-400, 0)
    nt.links.new(geom.outputs["Backfacing"], one_minus.inputs[1])

    mult = nt.nodes.new("ShaderNodeMath")
    mult.operation = "MULTIPLY"
    mult.inputs[1].default_value = strength
    mult.location = (-200, 0)
    nt.links.new(one_minus.outputs[0], mult.inputs[0])

    nt.links.new(mult.outputs[0], mix.inputs["Fac"])
    nt.links.new(proj_tex.outputs["Color"], mix.inputs["Color1"])
    if orig_tex is not None:
        nt.links.new(orig_tex.outputs["Color"], mix.inputs["Color2"])
    else:
        nt.links.new(orig_color.outputs["Color"], mix.inputs["Color2"])

    # Separate bake target node (must NOT be connected, otherwise bake is circular).
    bake_target = nt.nodes.new("ShaderNodeTexImage")
    bake_target.location = (-650, -250)
    bake_target.label = "BAKE_TARGET"

    return orig_tex, bake_target


def find_first_mesh_using_material(mat):
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for slot in obj.material_slots:
            if slot.material == mat:
                return obj
    return None


def bake_material(mat, bake_image, bake_target_node):
    # Ensure bake target is active (and not part of the shader evaluation).
    bake_target_node.image = bake_image
    for n in mat.node_tree.nodes:
        n.select = False
    bake_target_node.select = True
    mat.node_tree.nodes.active = bake_target_node

    obj = find_first_mesh_using_material(mat)
    if obj is None:
        raise RuntimeError(f'No mesh object uses material "{mat.name}"')

    # Create/update a camera-projected UV map on the mesh so the shader can sample the reference image.
    scene = bpy.context.scene
    cam = scene.camera
    if cam is None:
        raise RuntimeError("No active camera set for projection bake")

    mesh = obj.data
    proj_uv = mesh.uv_layers.get("UV_PROJ")
    if proj_uv is None:
        proj_uv = mesh.uv_layers.new(name="UV_PROJ")

    # Write per-loop UVs from camera projection (0..1 in view space).
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            vi = mesh.loops[li].vertex_index
            world_co = obj.matrix_world @ mesh.vertices[vi].co
            co = world_to_camera_view(scene, cam, world_co)
            proj_uv.data[li].uv = (co.x, co.y)

    # Avoid Blender baking multiple materials on the same mesh into their active image
    # nodes (which can trigger circular dependencies and produce invalid results).
    for slot in obj.material_slots:
        other = slot.material
        if other is None or other == mat or not other.use_nodes:
            continue
        nt = other.node_tree
        if nt is None:
            continue
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        emit = nt.nodes.new("ShaderNodeEmission")
        emit.inputs["Color"].default_value = (0.0, 0.0, 0.0, 1.0)
        nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])

    # Set proper context for baking.
    bpy.ops.object.select_all(action="DESELECT")
    obj.hide_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    if bpy.context.object and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")

    bpy.ops.object.bake(type="EMIT", margin=8, use_clear=True)


def main():
    args = parse_args()

    outdir = os.path.abspath(args.outdir)
    os.makedirs(outdir, exist_ok=True)

    bpy.ops.wm.read_homefile(use_empty=True)
    ensure_world()

    bpy.ops.import_scene.gltf(filepath=os.path.abspath(args.glb))

    center, size = compute_scene_bounds()
    cam = setup_camera(center, size)
    setup_lights(center, size)

    scene = bpy.context.scene
    scene.render.engine = args.engine
    # Bake needs cycles; keep CPU to avoid device configuration issues headlessly.
    if hasattr(scene, "cycles"):
        scene.cycles.device = "CPU"
        scene.cycles.samples = 64

    # Load reference image.
    ref_path = os.path.abspath(args.ref)
    ref_image = bpy.data.images.load(ref_path, check_existing=True)
    # Force-load pixels so the image is actually resident for Cycles.
    _ = ref_image.size[0]
    try:
        _ = ref_image.pixels[0]
    except Exception:
        pass

    # Collect materials to bake by regex.
    import re

    patterns = [re.compile(p.strip(), re.IGNORECASE) for p in args.materials.split(",") if p.strip()]
    mats = []
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        for pat in patterns:
            if pat.search(mat.name):
                mats.append(mat)
                break

    if not mats:
        raise RuntimeError("No materials matched. Try changing --materials.")

    # Bake per material to a PNG with the same dimensions as its original basecolor texture (if present).
    for mat in mats:
        base_node, _ = find_basecolor_image_node(mat)
        w, h = 1024, 1024
        if base_node and base_node.image:
            w = int(base_node.image.size[0])
            h = int(base_node.image.size[1])
        w = max(64, int(w * args.res_scale))
        h = max(64, int(h * args.res_scale))

        # Replace nodes with a projection mix and bake to a new image.
        orig_image = base_node.image if base_node and base_node.image else None
        _, bake_target = make_projection_mix_nodes(mat, ref_image, orig_image, args.strength)

        bake_image = bpy.data.images.new(name=f"bake_{mat.name}", width=w, height=h, alpha=True, float_buffer=False)
        bake_material(mat, bake_image, bake_target)

        out_path = os.path.join(outdir, f"{mat.name}.png")
        bake_image.filepath_raw = out_path
        bake_image.file_format = "PNG"
        bake_image.save()

        print("baked", mat.name, out_path)


if __name__ == "__main__":
    main()
