"""
Docling Document Parsing Service

This service provides a REST API for parsing documents using the Docling library.
It can handle various document formats and convert them to structured markdown content.
"""

import os
import tempfile
import traceback
from pathlib import Path
from typing import Optional, Union
from urllib.parse import urlparse

import requests
from docling.document_converter import DocumentConverter
from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, HttpUrl

app = FastAPI(
    title="Docling Document Parser",
    description="Parse documents into structured markdown content",
    version="1.0.0"
)

# Enable CORS for local development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class ParseURLRequest(BaseModel):
    url: HttpUrl
    format: Optional[str] = None

class ParseResponse(BaseModel):
    success: bool
    content: Optional[str] = None
    metadata: Optional[dict] = None
    citations: Optional[list] = None
    error: Optional[str] = None

class ParseWithCitationsRequest(BaseModel):
    url: HttpUrl
    enable_citations: bool = True
    format: Optional[str] = None

# Initialize document converter with enhanced options
try:
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions
    from docling.document_converter import PipelineOptions
    
    # Try to create enhanced pipeline options if available
    try:
        pipeline_options = PipelineOptions()
        # Check what options are available and configure them
        available_attrs = dir(pipeline_options)
        print(f"Available pipeline options: {[attr for attr in available_attrs if not attr.startswith('_')]}")
        
        # Configure any available options for better text extraction
        if hasattr(pipeline_options, 'do_table_structure'):
            pipeline_options.do_table_structure = True
        if hasattr(pipeline_options, 'table_structure_options'):
            if hasattr(pipeline_options.table_structure_options, 'do_cell_matching'):
                pipeline_options.table_structure_options.do_cell_matching = True
        
        converter = DocumentConverter(pipeline_options=pipeline_options)
        print("📖 Docling converter initialized with enhanced options")
    except Exception as e:
        print(f"📖 Enhanced options not available, using default converter: {e}")
        converter = DocumentConverter()
except Exception as e:
    print(f"📖 Using basic DocumentConverter due to import issues: {e}")
    converter = DocumentConverter()

@app.get("/health")
async def health_check():
    """Health check endpoint"""
    return {"status": "healthy", "service": "docling-parser"}

@app.post("/parse/url", response_model=ParseResponse)
async def parse_url(request: ParseURLRequest):
    """Parse a document from a URL"""
    try:
        # Download the file from URL
        response = requests.get(str(request.url), timeout=30)
        response.raise_for_status()
        
        # Get file extension from URL
        parsed_url = urlparse(str(request.url))
        file_extension = Path(parsed_url.path).suffix.lower()
        
        # Create temporary file
        with tempfile.NamedTemporaryFile(suffix=file_extension, delete=False) as tmp_file:
            tmp_file.write(response.content)
            tmp_path = tmp_file.name
        
        try:
            # Parse the document
            result = converter.convert(tmp_path)
            
            # Extract content and metadata
            content = result.document.export_to_markdown()
            
            # Extract citation information from document structure
            citations = []
            try:
                for page_idx, page in enumerate(result.document.pages):
                    for item in page.children:
                        if hasattr(item, 'prov') and item.prov:
                            citation = {
                                "page": page_idx + 1,
                                "bbox": {
                                    "x1": item.prov.bbox.l,
                                    "y1": item.prov.bbox.t,
                                    "x2": item.prov.bbox.r,
                                    "y2": item.prov.bbox.b,
                                    "coordinate_system": getattr(item.prov.bbox, 'coord_origin', 'top_left')
                                } if item.prov.bbox else None,
                                "text_snippet": item.text[:100] if hasattr(item, 'text') and item.text else "",
                                "item_type": item.__class__.__name__,
                                "char_span": {
                                    "start": item.prov.span.start,
                                    "end": item.prov.span.end
                                } if hasattr(item.prov, 'span') and item.prov.span else None
                            }
                            citations.append(citation)
            except Exception as citation_error:
                print(f"Citation extraction warning: {citation_error}")
            
            metadata = {
                "source_url": str(request.url),
                "file_type": file_extension,
                "content_length": len(content),
                "pages": len(result.document.pages) if hasattr(result.document, 'pages') else None,
                "total_citations": len(citations)
            }
            
            return ParseResponse(
                success=True,
                content=content,
                metadata=metadata,
                citations=citations
            )
            
        finally:
            # Clean up temporary file
            os.unlink(tmp_path)
            
    except requests.RequestException as e:
        raise HTTPException(
            status_code=400,
            detail=f"Failed to download document: {str(e)}"
        )
    except Exception as e:
        return ParseResponse(
            success=False,
            error=f"Document parsing failed: {str(e)}"
        )

@app.post("/parse/upload", response_model=ParseResponse)
async def parse_upload(file: UploadFile = File(...)):
    """Parse an uploaded document file"""
    try:
        # Validate file
        if not file.filename:
            raise HTTPException(status_code=400, detail="No filename provided")
        
        # Get file extension
        file_extension = Path(file.filename).suffix.lower()
        
        # Create temporary file
        with tempfile.NamedTemporaryFile(suffix=file_extension, delete=False) as tmp_file:
            content = await file.read()
            tmp_file.write(content)
            tmp_path = tmp_file.name
        
        try:
            # Parse the document
            result = converter.convert(tmp_path)
            
            # Extract content and metadata
            markdown_content = result.document.export_to_markdown()
            
            # Extract citation information from document structure
            citations = []
            try:
                for page_idx, page in enumerate(result.document.pages):
                    for item in page.children:
                        if hasattr(item, 'prov') and item.prov:
                            citation = {
                                "page": page_idx + 1,
                                "bbox": {
                                    "x1": item.prov.bbox.l,
                                    "y1": item.prov.bbox.t,
                                    "x2": item.prov.bbox.r,
                                    "y2": item.prov.bbox.b,
                                    "coordinate_system": getattr(item.prov.bbox, 'coord_origin', 'top_left')
                                } if item.prov.bbox else None,
                                "text_snippet": item.text[:100] if hasattr(item, 'text') and item.text else "",
                                "item_type": item.__class__.__name__,
                                "char_span": {
                                    "start": item.prov.span.start,
                                    "end": item.prov.span.end
                                } if hasattr(item.prov, 'span') and item.prov.span else None
                            }
                            citations.append(citation)
            except Exception as citation_error:
                print(f"Citation extraction warning: {citation_error}")
            
            metadata = {
                "filename": file.filename,
                "file_type": file_extension,
                "content_length": len(markdown_content),
                "file_size": len(content),
                "pages": len(result.document.pages) if hasattr(result.document, 'pages') else None,
                "total_citations": len(citations)
            }
            
            return ParseResponse(
                success=True,
                content=markdown_content,
                metadata=metadata,
                citations=citations
            )
            
        finally:
            # Clean up temporary file
            os.unlink(tmp_path)
            
    except Exception as e:
        return ParseResponse(
            success=False,
            error=f"Document parsing failed: {str(e)}"
        )

@app.post("/parse/cited", response_model=ParseResponse)
async def parse_with_citations(request: ParseWithCitationsRequest):
    """Parse a document with enhanced citation tracking"""
    try:
        # Download the file from URL
        response = requests.get(str(request.url), timeout=30)
        response.raise_for_status()
        
        # Get file extension from URL
        parsed_url = urlparse(str(request.url))
        file_extension = Path(parsed_url.path).suffix.lower()
        
        # Create temporary file
        with tempfile.NamedTemporaryFile(suffix=file_extension, delete=False) as tmp_file:
            tmp_file.write(response.content)
            tmp_path = tmp_file.name
        
        try:
            # Parse the document with enhanced options
            result = converter.convert(tmp_path)
            
            # Extract content with citation markers if enabled
            content = result.document.export_to_markdown()
            
            # Enhanced citation extraction with more details
            citations = []
            if request.enable_citations:
                try:
                    for page_idx, page in enumerate(result.document.pages):
                        for item in page.children:
                            if hasattr(item, 'prov') and item.prov:
                                # Create unique citation ID
                                citation_id = f"cite_{page_idx + 1}_{len(citations) + 1}"
                                
                                citation = {
                                    "id": citation_id,
                                    "page": page_idx + 1,
                                    "bbox": {
                                        "x1": item.prov.bbox.l,
                                        "y1": item.prov.bbox.t,
                                        "x2": item.prov.bbox.r,
                                        "y2": item.prov.bbox.b,
                                        "width": item.prov.bbox.r - item.prov.bbox.l,
                                        "height": item.prov.bbox.b - item.prov.bbox.t,
                                        "coordinate_system": getattr(item.prov.bbox, 'coord_origin', 'top_left')
                                    } if item.prov.bbox else None,
                                    "text": item.text if hasattr(item, 'text') else "",
                                    "text_snippet": (item.text[:100] + "...") if hasattr(item, 'text') and len(item.text) > 100 else (item.text if hasattr(item, 'text') else ""),
                                    "item_type": item.__class__.__name__,
                                    "char_span": {
                                        "start": item.prov.span.start,
                                        "end": item.prov.span.end,
                                        "length": item.prov.span.end - item.prov.span.start if hasattr(item.prov.span, 'start') and hasattr(item.prov.span, 'end') else None
                                    } if hasattr(item.prov, 'span') and item.prov.span else None,
                                    "source_url": str(request.url),
                                    "extraction_timestamp": None  # Could add timestamp if needed
                                }
                                citations.append(citation)
                except Exception as citation_error:
                    print(f"Enhanced citation extraction warning: {citation_error}")
            
            metadata = {
                "source_url": str(request.url),
                "file_type": file_extension,
                "content_length": len(content),
                "pages": len(result.document.pages) if hasattr(result.document, 'pages') else None,
                "total_citations": len(citations),
                "citations_enabled": request.enable_citations,
                "parsing_method": "enhanced_with_coordinates"
            }
            
            return ParseResponse(
                success=True,
                content=content,
                metadata=metadata,
                citations=citations if request.enable_citations else None
            )
            
        finally:
            # Clean up temporary file
            os.unlink(tmp_path)
            
    except requests.RequestException as e:
        raise HTTPException(
            status_code=400,
            detail=f"Failed to download document: {str(e)}"
        )
    except Exception as e:
        return ParseResponse(
            success=False,
            error=f"Document parsing failed: {str(e)}"
        )

@app.get("/formats")
async def get_supported_formats():
    """Get list of supported document formats"""
    return {
        "supported_formats": [
            ".pdf", ".docx", ".pptx", ".xlsx", 
            ".html", ".md", ".txt", ".rtf"
        ],
        "description": "Supported document formats for parsing"
    }

@app.post("/parse/enhanced", response_model=ParseResponse)
async def parse_enhanced(request: ParseURLRequest):
    """Parse a document with enhanced header/footer extraction"""
    try:
        # Download the file from URL with proper headers for Google Drive
        headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
        }
        
        print(f"📖 Enhanced parsing: Downloading from URL: {request.url}")
        response = requests.get(str(request.url), timeout=30, headers=headers, allow_redirects=True)
        response.raise_for_status()
        print(f"📖 Enhanced parsing: Downloaded {len(response.content)} bytes")
        
        # Get file extension from URL or content-type
        parsed_url = urlparse(str(request.url))
        file_extension = Path(parsed_url.path).suffix.lower()
        
        # If no extension in URL (common with signed URLs), try to detect from content-type
        if not file_extension:
            content_type = response.headers.get('content-type', '').lower()
            if 'wordprocessingml' in content_type or 'msword' in content_type:
                file_extension = '.docx'
            elif 'pdf' in content_type:
                file_extension = '.pdf'
            elif 'spreadsheetml' in content_type or 'ms-excel' in content_type:
                file_extension = '.xlsx'
            else:
                file_extension = '.docx'  # Default for Office docs
        
        print(f"📖 Enhanced parsing: Detected file extension: {file_extension}")
        
        # Create temporary file
        with tempfile.NamedTemporaryFile(suffix=file_extension, delete=False) as tmp_file:
            tmp_file.write(response.content)
            tmp_path = tmp_file.name
        
        try:
            # For Word documents, try multiple parsing approaches
            if file_extension in ['.docx', '.doc']:
                # Try python-docx first for better header extraction
                try:
                    import docx
                    doc = docx.Document(tmp_path)
                    
                    # Extract all text including headers and footers
                    full_text = []
                    
                    # Extract headers
                    for section in doc.sections:
                        if section.header:
                            header_text = []
                            for paragraph in section.header.paragraphs:
                                if paragraph.text.strip():
                                    header_text.append(paragraph.text.strip())
                            if header_text:
                                full_text.extend(header_text)
                    
                    # Extract main document text
                    for paragraph in doc.paragraphs:
                        if paragraph.text.strip():
                            full_text.append(paragraph.text.strip())
                    
                    # Extract footers
                    for section in doc.sections:
                        if section.footer:
                            footer_text = []
                            for paragraph in section.footer.paragraphs:
                                if paragraph.text.strip():
                                    footer_text.append(paragraph.text.strip())
                            if footer_text:
                                full_text.extend(footer_text)
                    
                    docx_content = '\n'.join(full_text) if full_text else ""
                    
                    if docx_content.strip():
                        return ParseResponse(
                            success=True,
                            content=docx_content,
                            metadata={
                                "source_url": str(request.url),
                                "file_type": file_extension,
                                "content_length": len(docx_content),
                                "parsing_method": "python-docx_enhanced"
                            }
                        )
                except ImportError:
                    print("📖 python-docx not available, falling back to Docling")
                except Exception as e:
                    print(f"📖 python-docx parsing failed: {e}, falling back to Docling")
            
            # Fallback to Docling
            result = converter.convert(tmp_path)
            content = result.document.export_to_markdown()
            
            return ParseResponse(
                success=True,
                content=content,
                metadata={
                    "source_url": str(request.url),
                    "file_type": file_extension,
                    "content_length": len(content),
                    "parsing_method": "docling_fallback"
                }
            )
            
        finally:
            # Clean up temporary file
            os.unlink(tmp_path)
            
    except requests.RequestException as e:
        print(f"📖 Enhanced parsing: Request error - {str(e)}")
        print(f"📖 Enhanced parsing: URL that failed - {request.url}")
        # Return error instead of raising HTTP exception
        return ParseResponse(
            success=False,
            error=f"Failed to download document: {str(e)}"
        )
    except Exception as e:
        print(f"📖 Enhanced parsing: General error - {str(e)}")
        return ParseResponse(
            success=False,
            error=f"Enhanced parsing failed: {str(e)}\n\nTraceback:\n{traceback.format_exc()}"
        )

@app.post("/parse/debug")
async def parse_debug(request: ParseURLRequest):
    """Parse a document with detailed debugging information"""
    try:
        # Download the file from URL
        response = requests.get(str(request.url), timeout=30)
        response.raise_for_status()
        
        # Get file extension from URL
        parsed_url = urlparse(str(request.url))
        file_extension = Path(parsed_url.path).suffix.lower()
        
        # Create temporary file
        with tempfile.NamedTemporaryFile(suffix=file_extension, delete=False) as tmp_file:
            tmp_file.write(response.content)
            tmp_path = tmp_file.name
        
        try:
            # Parse the document
            result = converter.convert(tmp_path)
            
            # Extract detailed debugging information
            debug_info = {
                "document_pages": len(result.document.pages),
                "total_items": 0,
                "item_types": {},
                "page_details": []
            }
            
            # Analyze each page in detail
            for page_idx, page in enumerate(result.document.pages):
                page_info = {
                    "page_number": page_idx + 1,
                    "items_count": len(page.children),
                    "items": []
                }
                
                debug_info["total_items"] += len(page.children)
                
                for item in page.children:
                    item_type = item.__class__.__name__
                    debug_info["item_types"][item_type] = debug_info["item_types"].get(item_type, 0) + 1
                    
                    item_info = {
                        "type": item_type,
                        "text_length": len(item.text) if hasattr(item, 'text') and item.text else 0,
                        "text_preview": (item.text[:100] + "...") if hasattr(item, 'text') and item.text and len(item.text) > 100 else (item.text if hasattr(item, 'text') else ""),
                        "has_bbox": hasattr(item, 'prov') and item.prov and hasattr(item.prov, 'bbox') and item.prov.bbox is not None
                    }
                    page_info["items"].append(item_info)
                
                debug_info["page_details"].append(page_info)
            
            # Get the standard markdown content
            content = result.document.export_to_markdown()
            
            return ParseResponse(
                success=True,
                content=content,
                metadata={
                    "source_url": str(request.url),
                    "file_type": file_extension,
                    "content_length": len(content),
                    "debug_info": debug_info
                }
            )
            
        finally:
            # Clean up temporary file
            os.unlink(tmp_path)
            
    except requests.RequestException as e:
        raise HTTPException(
            status_code=400,
            detail=f"Failed to download document: {str(e)}"
        )
    except Exception as e:
        return ParseResponse(
            success=False,
            error=f"Document parsing failed: {str(e)}\n\nTraceback:\n{traceback.format_exc()}"
        )

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000)