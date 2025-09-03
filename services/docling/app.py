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

# Initialize document converter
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

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000)