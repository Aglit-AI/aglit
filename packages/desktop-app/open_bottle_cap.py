import bpy

# This script runs after Blender opens with the blend file
# It zooms to fit all objects and maximizes the 3D viewport

def zoom_and_fullscreen():
    # Find the 3D View area
    for area in bpy.context.screen.areas:
        if area.type == 'VIEW_3D':
            # Set shading to Material Preview for nice colors
            for space in area.spaces:
                if space.type == 'VIEW_3D':
                    space.shading.type = 'MATERIAL'

            # Override context for view operations
            with bpy.context.temp_override(area=area):
                # Zoom to fit all objects
                bpy.ops.view3d.view_all()
                # Toggle fullscreen for the 3D viewport area
                bpy.ops.screen.screen_full_area()
            break

# Register as a timer to run after Blender fully loads
bpy.app.timers.register(zoom_and_fullscreen, first_interval=0.5)
