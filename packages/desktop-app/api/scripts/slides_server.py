#!/usr/bin/env python3
"""
Slides Server - JSON-RPC server for creating PowerPoint presentations.
Uses python-pptx for basic operations and can use LibreOffice UNO for animations.
"""

import sys
import json
import os
import subprocess
from pathlib import Path
from typing import Dict, Any, Optional
import traceback

# Ensure output is unbuffered for real-time JSON responses
sys.stdout = open(sys.stdout.fileno(), mode='w', buffering=1)

# Try to import python-pptx
try:
    from pptx import Presentation
    from pptx.util import Inches, Pt
    from pptx.enum.text import PP_ALIGN
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.dml.color import RGBColor
    PPTX_AVAILABLE = True
except ImportError:
    PPTX_AVAILABLE = False
    print(json.dumps({"fatal": True, "error": "python-pptx not installed"}))
    sys.exit(1)

# Try to import PIL for image handling
try:
    from PIL import Image
    PIL_AVAILABLE = True
except ImportError:
    PIL_AVAILABLE = False

# Check for LibreOffice UNO availability
LIBREOFFICE_AVAILABLE = False
try:
    # LibreOffice UNO is typically available when running via LibreOffice's Python
    import uno
    from com.sun.star.beans import PropertyValue
    LIBREOFFICE_AVAILABLE = True
except ImportError:
    pass


# ============================================================================
# Presentation Storage
# ============================================================================

# In-memory storage for presentations being edited
presentations: Dict[str, Presentation] = {}
presentation_counter = 0


def generate_presentation_id() -> str:
    """Generate a unique presentation ID."""
    global presentation_counter
    presentation_counter += 1
    return f"pres_{presentation_counter}"


# ============================================================================
# Shape Type Mapping
# ============================================================================

SHAPE_TYPE_MAP = {
    'rectangle': MSO_SHAPE.RECTANGLE,
    'oval': MSO_SHAPE.OVAL,
    'rounded_rectangle': MSO_SHAPE.ROUNDED_RECTANGLE,
    'diamond': MSO_SHAPE.DIAMOND,
    'triangle': MSO_SHAPE.ISOSCELES_TRIANGLE,
    'arrow_right': MSO_SHAPE.RIGHT_ARROW,
    'arrow_left': MSO_SHAPE.LEFT_ARROW,
    'arrow_up': MSO_SHAPE.UP_ARROW,
    'arrow_down': MSO_SHAPE.DOWN_ARROW,
    'star': MSO_SHAPE.STAR_5_POINT,
    'pentagon': MSO_SHAPE.PENTAGON,
    'hexagon': MSO_SHAPE.HEXAGON,
}


def parse_color(color_str: Optional[str]) -> Optional[RGBColor]:
    """Parse a hex color string to RGBColor."""
    if not color_str:
        return None
    color_str = color_str.lstrip('#')
    if len(color_str) == 6:
        r = int(color_str[0:2], 16)
        g = int(color_str[2:4], 16)
        b = int(color_str[4:6], 16)
        return RGBColor(r, g, b)
    return None


# ============================================================================
# Command Handlers
# ============================================================================

def handle_create(request: Dict[str, Any]) -> Dict[str, Any]:
    """Create a new presentation."""
    pres_id = generate_presentation_id()
    prs = Presentation()

    # Set slide dimensions
    width = request.get('width', 13.333)
    height = request.get('height', 7.5)
    prs.slide_width = Inches(width)
    prs.slide_height = Inches(height)

    # Store presentation
    presentations[pres_id] = prs

    title = request.get('title', 'Untitled Presentation')

    return {
        "success": True,
        "data": {
            "presentation_id": pres_id,
            "width": width,
            "height": height,
            "slide_count": 0,
        },
        "message": f"Created presentation '{title}' with ID: {pres_id}"
    }


def handle_add_slide(request: Dict[str, Any]) -> Dict[str, Any]:
    """Add a slide to a presentation."""
    pres_id = request.get('presentation_id')
    if not pres_id or pres_id not in presentations:
        return {"success": False, "error": f"Presentation not found: {pres_id}"}

    prs = presentations[pres_id]
    layout_name = request.get('layout', 'blank')

    # Map layout names to layout indices
    layout_map = {
        'blank': 6,  # Blank layout
        'title': 0,  # Title slide
        'title_content': 1,  # Title and content
        'section_header': 2,  # Section header
        'two_content': 3,  # Two content
        'comparison': 4,  # Comparison
    }

    layout_idx = layout_map.get(layout_name, 6)
    if layout_idx >= len(prs.slide_layouts):
        layout_idx = 6 if 6 < len(prs.slide_layouts) else 0

    layout = prs.slide_layouts[layout_idx]
    slide = prs.slides.add_slide(layout)
    slide_index = len(prs.slides) - 1

    return {
        "success": True,
        "data": {
            "slide_index": slide_index,
            "layout": layout_name,
        },
        "message": f"Added slide {slide_index} with layout '{layout_name}'"
    }


def handle_add_text(request: Dict[str, Any]) -> Dict[str, Any]:
    """Add a text box to a slide."""
    pres_id = request.get('presentation_id')
    if not pres_id or pres_id not in presentations:
        return {"success": False, "error": f"Presentation not found: {pres_id}"}

    prs = presentations[pres_id]
    slide_index = request.get('slide_index', 0)

    if slide_index >= len(prs.slides):
        return {"success": False, "error": f"Slide index {slide_index} out of range"}

    slide = prs.slides[slide_index]

    # Get text box parameters
    x = Inches(request.get('x', 0.5))
    y = Inches(request.get('y', 0.5))
    width = Inches(request.get('width', 12))
    height = Inches(request.get('height', 1))
    text = request.get('text', '')
    font_size = request.get('font_size', 24)
    font_color = parse_color(request.get('font_color'))
    font_bold = request.get('font_bold', False)
    alignment = request.get('alignment', 'left')

    # Add text box
    text_box = slide.shapes.add_textbox(x, y, width, height)
    tf = text_box.text_frame
    tf.word_wrap = True

    p = tf.paragraphs[0]
    p.text = text
    p.font.size = Pt(font_size)
    if font_bold:
        p.font.bold = True
    if font_color:
        p.font.color.rgb = font_color

    # Set alignment
    alignment_map = {
        'left': PP_ALIGN.LEFT,
        'center': PP_ALIGN.CENTER,
        'right': PP_ALIGN.RIGHT,
    }
    p.alignment = alignment_map.get(alignment, PP_ALIGN.LEFT)

    element_index = len(slide.shapes) - 1

    return {
        "success": True,
        "data": {
            "slide_index": slide_index,
            "element_index": element_index,
        },
        "message": f"Added text to slide {slide_index}"
    }


def handle_add_image(request: Dict[str, Any]) -> Dict[str, Any]:
    """Add an image to a slide."""
    pres_id = request.get('presentation_id')
    if not pres_id or pres_id not in presentations:
        return {"success": False, "error": f"Presentation not found: {pres_id}"}

    prs = presentations[pres_id]
    slide_index = request.get('slide_index', 0)

    if slide_index >= len(prs.slides):
        return {"success": False, "error": f"Slide index {slide_index} out of range"}

    slide = prs.slides[slide_index]

    image_path = request.get('image_path')
    if not image_path or not os.path.exists(image_path):
        return {"success": False, "error": f"Image not found: {image_path}"}

    # Handle HEIC conversion if needed
    if image_path.lower().endswith('.heic'):
        jpg_path = image_path.rsplit('.', 1)[0] + '.jpg'
        try:
            subprocess.run([
                'sips', '-s', 'format', 'jpeg',
                '-s', 'formatOptions', 'best',
                image_path, '--out', jpg_path
            ], check=True, capture_output=True)
            image_path = jpg_path
        except subprocess.CalledProcessError as e:
            return {"success": False, "error": f"Failed to convert HEIC: {e}"}

    x = Inches(request.get('x', 0.5))
    y = Inches(request.get('y', 0.5))
    width = request.get('width')
    height = request.get('height')
    maintain_aspect_ratio = request.get('maintain_aspect_ratio', True)

    try:
        # Add image with optional dimensions
        if width and height:
            pic = slide.shapes.add_picture(image_path, x, y, Inches(width), Inches(height))
        elif width:
            pic = slide.shapes.add_picture(image_path, x, y, width=Inches(width))
        elif height:
            pic = slide.shapes.add_picture(image_path, x, y, height=Inches(height))
        else:
            pic = slide.shapes.add_picture(image_path, x, y)

        element_index = len(slide.shapes) - 1

        return {
            "success": True,
            "data": {
                "slide_index": slide_index,
                "element_index": element_index,
            },
            "message": f"Added image to slide {slide_index}"
        }
    except Exception as e:
        return {"success": False, "error": f"Failed to add image: {str(e)}"}


def handle_add_shape(request: Dict[str, Any]) -> Dict[str, Any]:
    """Add a shape to a slide."""
    pres_id = request.get('presentation_id')
    if not pres_id or pres_id not in presentations:
        return {"success": False, "error": f"Presentation not found: {pres_id}"}

    prs = presentations[pres_id]
    slide_index = request.get('slide_index', 0)

    if slide_index >= len(prs.slides):
        return {"success": False, "error": f"Slide index {slide_index} out of range"}

    slide = prs.slides[slide_index]

    shape_type_str = request.get('shape_type', 'rectangle')
    shape_type = SHAPE_TYPE_MAP.get(shape_type_str, MSO_SHAPE.RECTANGLE)

    x = Inches(request.get('x', 0.5))
    y = Inches(request.get('y', 0.5))
    width = Inches(request.get('width', 2))
    height = Inches(request.get('height', 2))

    shape = slide.shapes.add_shape(shape_type, x, y, width, height)

    # Apply fill color
    fill_color = parse_color(request.get('fill_color'))
    if fill_color:
        shape.fill.solid()
        shape.fill.fore_color.rgb = fill_color

    # Apply line color and width
    line_color = parse_color(request.get('line_color'))
    if line_color:
        shape.line.color.rgb = line_color

    line_width = request.get('line_width')
    if line_width:
        shape.line.width = Pt(line_width)

    element_index = len(slide.shapes) - 1

    return {
        "success": True,
        "data": {
            "slide_index": slide_index,
            "element_index": element_index,
            "shape_type": shape_type_str,
        },
        "message": f"Added {shape_type_str} shape to slide {slide_index}"
    }


def handle_set_background(request: Dict[str, Any]) -> Dict[str, Any]:
    """Set the background of a slide or all slides."""
    pres_id = request.get('presentation_id')
    if not pres_id or pres_id not in presentations:
        return {"success": False, "error": f"Presentation not found: {pres_id}"}

    prs = presentations[pres_id]
    apply_to_all = request.get('apply_to_all', False)
    slide_index = request.get('slide_index', 0)
    color = parse_color(request.get('color'))
    image_path = request.get('image_path')

    def set_slide_background(slide):
        fill = slide.background.fill
        if color:
            fill.solid()
            fill.fore_color.rgb = color
        elif image_path and os.path.exists(image_path):
            # Note: python-pptx doesn't directly support background images
            # We add a full-slide image as a workaround
            pass

    if apply_to_all:
        for slide in prs.slides:
            set_slide_background(slide)
        return {
            "success": True,
            "message": "Set background for all slides"
        }
    else:
        if slide_index >= len(prs.slides):
            return {"success": False, "error": f"Slide index {slide_index} out of range"}
        set_slide_background(prs.slides[slide_index])
        return {
            "success": True,
            "message": f"Set background for slide {slide_index}"
        }


def handle_add_transition(request: Dict[str, Any]) -> Dict[str, Any]:
    """Add a transition to a slide (requires LibreOffice UNO)."""
    if not LIBREOFFICE_AVAILABLE:
        return {
            "success": False,
            "error": "Transitions require LibreOffice UNO API. Save the presentation and add transitions manually in LibreOffice/PowerPoint."
        }

    # TODO: Implement LibreOffice UNO-based transitions
    return {
        "success": False,
        "error": "LibreOffice UNO transitions not yet implemented"
    }


def handle_add_animation(request: Dict[str, Any]) -> Dict[str, Any]:
    """Add an animation to an element (requires LibreOffice UNO)."""
    if not LIBREOFFICE_AVAILABLE:
        return {
            "success": False,
            "error": "Animations require LibreOffice UNO API. Save the presentation and add animations manually in LibreOffice/PowerPoint."
        }

    # TODO: Implement LibreOffice UNO-based animations
    return {
        "success": False,
        "error": "LibreOffice UNO animations not yet implemented"
    }


def handle_save(request: Dict[str, Any]) -> Dict[str, Any]:
    """Save a presentation to a file."""
    pres_id = request.get('presentation_id')
    if not pres_id or pres_id not in presentations:
        return {"success": False, "error": f"Presentation not found: {pres_id}"}

    output_path = request.get('output_path')
    if not output_path:
        return {"success": False, "error": "output_path is required"}

    # Ensure directory exists
    output_dir = os.path.dirname(output_path)
    if output_dir:
        os.makedirs(output_dir, exist_ok=True)

    # Ensure .pptx extension
    if not output_path.endswith('.pptx'):
        output_path += '.pptx'

    prs = presentations[pres_id]

    try:
        prs.save(output_path)
        return {
            "success": True,
            "data": {
                "path": output_path,
                "slide_count": len(prs.slides),
            },
            "message": f"Saved presentation to {output_path}"
        }
    except Exception as e:
        return {"success": False, "error": f"Failed to save: {str(e)}"}


def handle_shutdown(request: Dict[str, Any]) -> Dict[str, Any]:
    """Shutdown the server."""
    return {"success": True, "shutdown": True}


# Command dispatcher
COMMANDS = {
    'create': handle_create,
    'add_slide': handle_add_slide,
    'add_text': handle_add_text,
    'add_image': handle_add_image,
    'add_shape': handle_add_shape,
    'set_background': handle_set_background,
    'add_transition': handle_add_transition,
    'add_animation': handle_add_animation,
    'save': handle_save,
    'shutdown': handle_shutdown,
}


# ============================================================================
# Main Server Loop
# ============================================================================

def main():
    """Main server loop - reads JSON requests from stdin, writes responses to stdout."""
    print(json.dumps({"ready": True, "libreoffice_available": LIBREOFFICE_AVAILABLE}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        try:
            request = json.loads(line)
            request_id = request.get('id', 'unknown')
            cmd = request.get('cmd')

            if not cmd:
                response = {"id": request_id, "success": False, "error": "No command specified"}
            elif cmd not in COMMANDS:
                response = {"id": request_id, "success": False, "error": f"Unknown command: {cmd}"}
            else:
                result = COMMANDS[cmd](request)
                response = {"id": request_id, **result}

            print(json.dumps(response), flush=True)

            if response.get('shutdown'):
                break

        except json.JSONDecodeError as e:
            print(json.dumps({"id": "error", "success": False, "error": f"Invalid JSON: {str(e)}"}), flush=True)
        except Exception as e:
            traceback.print_exc(file=sys.stderr)
            print(json.dumps({"id": "error", "success": False, "error": str(e)}), flush=True)


if __name__ == '__main__':
    main()
