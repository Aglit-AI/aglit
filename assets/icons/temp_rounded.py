
import sys
from PIL import Image, ImageDraw
import os

size = 1024
radius = 229
padding = 0
icon_size = 1024

# Get the directory where this script is located
script_dir = os.path.dirname(os.path.abspath(__file__))

# Create white rounded rectangle background
bg = Image.new('RGBA', (size, size), (255, 255, 255, 255))
mask = Image.new('L', (size, size), 0)
draw = ImageDraw.Draw(mask)
draw.rounded_rectangle([0, 0, size-1, size-1], radius=radius, fill=255)
bg.putalpha(mask)

# Load and resize the star icon
try:
    icon_path = os.path.join(script_dir, 'icon.png')
    icon = Image.open(icon_path).convert('RGBA')
    icon = icon.resize((icon_size, icon_size), Image.LANCZOS)

    # Calculate position to center the icon
    x = (size - icon_size) // 2
    y = (size - icon_size) // 2

    # Composite the icon onto the background
    bg.paste(icon, (x, y), icon)
    output_path = os.path.join(script_dir, 'icon-1024x1024.png')
    bg.save(output_path)
    print("Success")
except Exception as e:
    print(f"Error: {e}")
    sys.exit(1)
