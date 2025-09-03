#!/bin/bash

# Docling Service Startup Script

set -e

SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )"
cd "$SCRIPT_DIR"

echo "🚀 Starting Docling Document Parsing Service..."

# Check if virtual environment exists
if [ ! -d "venv" ]; then
    echo "📦 Creating Python virtual environment..."
    python3 -m venv venv
fi

# Activate virtual environment
source venv/bin/activate

# Install/upgrade dependencies
echo "📋 Installing dependencies..."
pip install -r requirements.txt

# Start the FastAPI server
echo "🌐 Starting server on http://127.0.0.1:8000"
echo "📚 API documentation available at http://127.0.0.1:8000/docs"
python app.py