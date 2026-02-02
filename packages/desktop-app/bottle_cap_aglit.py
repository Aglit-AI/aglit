import bpy
import math
import os

# Clear existing objects
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete(use_global=False)

# Create the main bottle cap body (cylinder)
bpy.ops.mesh.primitive_cylinder_add(
    radius=1.5,
    depth=0.4,
    location=(0, 0, 0.2)
)
cap_body = bpy.context.active_object
cap_body.name = "BottleCapBody"

# Create the inner depression (for the seal area)
bpy.ops.mesh.primitive_cylinder_add(
    radius=1.35,
    depth=0.15,
    location=(0, 0, 0.05)
)
inner_depression = bpy.context.active_object
inner_depression.name = "InnerDepression"

# Boolean subtract to create the hollow inside
modifier = cap_body.modifiers.new(name="Boolean", type='BOOLEAN')
modifier.operation = 'DIFFERENCE'
modifier.object = inner_depression
bpy.context.view_layer.objects.active = cap_body
bpy.ops.object.modifier_apply(modifier="Boolean")

# Delete the inner depression object
bpy.data.objects.remove(inner_depression, do_unlink=True)

# Create ridges around the cap edge (for grip)
num_ridges = 36
for i in range(num_ridges):
    angle = (2 * math.pi * i) / num_ridges
    x = 1.55 * math.cos(angle)
    y = 1.55 * math.sin(angle)

    bpy.ops.mesh.primitive_cube_add(
        size=0.12,
        location=(x, y, 0.2)
    )
    ridge = bpy.context.active_object
    ridge.name = f"Ridge_{i}"
    ridge.scale = (0.5, 0.15, 1.0)
    ridge.rotation_euler = (0, 0, angle)

    # Join ridge to cap body
    bpy.ops.object.select_all(action='DESELECT')
    ridge.select_set(True)
    cap_body.select_set(True)
    bpy.context.view_layer.objects.active = cap_body
    bpy.ops.object.join()

# Add the "Aglit" text on top of the cap
bpy.ops.object.text_add(location=(0, 0, 0.41))
text_obj = bpy.context.active_object
text_obj.name = "AglitText"
text_obj.data.body = "Aglit"
text_obj.data.align_x = 'CENTER'
text_obj.data.align_y = 'CENTER'
text_obj.data.size = 0.5
text_obj.data.extrude = 0.05

# Center the text
text_obj.location = (0, -0.15, 0.41)

# Convert text to mesh for 3D printing
bpy.ops.object.select_all(action='DESELECT')
text_obj.select_set(True)
bpy.context.view_layer.objects.active = text_obj
bpy.ops.object.convert(target='MESH')

# Add material to cap body (red cap color)
cap_material = bpy.data.materials.new(name="CapMaterial")
cap_material.node_tree.nodes["Principled BSDF"].inputs[0].default_value = (0.8, 0.1, 0.1, 1)  # Red
cap_body.data.materials.append(cap_material)

# Add material to text (white)
text_material = bpy.data.materials.new(name="TextMaterial")
text_material.node_tree.nodes["Principled BSDF"].inputs[0].default_value = (1, 1, 1, 1)  # White
text_obj.data.materials.append(text_material)

# Set up the camera for a good view
bpy.ops.object.camera_add(location=(4, -4, 3))
camera = bpy.context.active_object
camera.name = "Camera"
camera.rotation_euler = (math.radians(60), 0, math.radians(45))
bpy.context.scene.camera = camera

# Add lighting
bpy.ops.object.light_add(type='SUN', location=(5, -5, 10))
sun = bpy.context.active_object
sun.name = "Sun"
sun.data.energy = 3

# Set render settings for preview
bpy.context.scene.render.engine = 'CYCLES'
bpy.context.scene.cycles.samples = 128

# Save the file next to this script for cross-platform consistency
script_dir = os.path.dirname(os.path.abspath(__file__))
output_path = os.path.join(script_dir, "bottle_cap_aglit.blend")
bpy.ops.wm.save_as_mainfile(filepath=output_path)

print(f"Bottle cap saved to: {output_path}")
