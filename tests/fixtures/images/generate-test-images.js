#!/usr/bin/env node

/**
 * Generate simple test images for testing image attachment functionality
 * Uses canvas to create PNG images with basic content
 */

const fs = require('fs');
const path = require('path');

// Check if canvas is available
let createCanvas;
try {
  const Canvas = require('canvas');
  createCanvas = Canvas.createCanvas;
} catch (error) {
  console.error('Canvas module not available. Install with: npm install canvas');
  console.log('Generating placeholder text files instead...');

  // Create placeholder text files as fallback
  const placeholders = [
    { name: 'simple-text.txt', content: 'This is a test image placeholder for simple-text.png' },
    { name: 'ui-mockup.txt', content: 'This is a test image placeholder for ui-mockup.png' },
    { name: 'code-snippet.txt', content: 'This is a test image placeholder for code-snippet.png' },
  ];

  placeholders.forEach(({ name, content }) => {
    const filePath = path.join(__dirname, name);
    fs.writeFileSync(filePath, content);
    console.log(`Created placeholder: ${name}`);
  });

  process.exit(0);
}

const imagesDir = __dirname;

// Image 1: Simple text on white background
function createSimpleTextImage() {
  const canvas = createCanvas(400, 300);
  const ctx = canvas.getContext('2d');

  // White background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 400, 300);

  // Black text
  ctx.fillStyle = '#000000';
  ctx.font = 'bold 48px Arial';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Test Image 123', 200, 150);

  // Add some smaller text
  ctx.font = '24px Arial';
  ctx.fillText('Vision API Test', 200, 200);

  const buffer = canvas.toBuffer('image/png');
  const filePath = path.join(imagesDir, 'simple-text.png');
  fs.writeFileSync(filePath, buffer);
  console.log(`Created: simple-text.png (${buffer.length} bytes)`);
}

// Image 2: UI mockup with buttons
function createUIMockupImage() {
  const canvas = createCanvas(600, 400);
  const ctx = canvas.getContext('2d');

  // Light gray background
  ctx.fillStyle = '#f0f0f0';
  ctx.fillRect(0, 0, 600, 400);

  // Header bar
  ctx.fillStyle = '#3b82f6';
  ctx.fillRect(0, 0, 600, 60);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 24px Arial';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('Sample Application', 20, 30);

  // Button 1
  ctx.fillStyle = '#10b981';
  ctx.fillRect(50, 120, 150, 50);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 18px Arial';
  ctx.textAlign = 'center';
  ctx.fillText('Submit', 125, 145);

  // Button 2
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(250, 120, 150, 50);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('Cancel', 325, 145);

  // Text field
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(50, 220, 350, 40);
  ctx.strokeStyle = '#d1d5db';
  ctx.lineWidth = 2;
  ctx.strokeRect(50, 220, 350, 40);
  ctx.fillStyle = '#9ca3af';
  ctx.font = '16px Arial';
  ctx.textAlign = 'left';
  ctx.fillText('Enter text here...', 60, 240);

  const buffer = canvas.toBuffer('image/png');
  const filePath = path.join(imagesDir, 'ui-mockup.png');
  fs.writeFileSync(filePath, buffer);
  console.log(`Created: ui-mockup.png (${buffer.length} bytes)`);
}

// Image 3: Code snippet
function createCodeSnippetImage() {
  const canvas = createCanvas(700, 400);
  const ctx = canvas.getContext('2d');

  // Dark background (like VS Code dark theme)
  ctx.fillStyle = '#1e1e1e';
  ctx.fillRect(0, 0, 700, 400);

  // Code text
  const codeLines = [
    'function greet(name: string): string {',
    '  const message = `Hello, ${name}!`;',
    '  console.log(message);',
    '  return message;',
    '}',
    '',
    'greet("World");',
  ];

  ctx.font = '16px "Courier New", monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  let y = 40;
  codeLines.forEach((line, index) => {
    // Line numbers
    ctx.fillStyle = '#858585';
    ctx.fillText(String(index + 1).padStart(2, ' '), 20, y);

    // Code content with basic syntax highlighting
    ctx.fillStyle = '#d4d4d4';
    if (line.includes('function') || line.includes('const') || line.includes('return')) {
      ctx.fillStyle = '#569cd6'; // Keywords in blue
    } else if (line.includes('string')) {
      ctx.fillStyle = '#4ec9b0'; // Types in teal
    } else if (line.includes('"') || line.includes('`')) {
      ctx.fillStyle = '#ce9178'; // Strings in orange
    }
    ctx.fillText(line, 60, y);
    y += 24;
  });

  const buffer = canvas.toBuffer('image/png');
  const filePath = path.join(imagesDir, 'code-snippet.png');
  fs.writeFileSync(filePath, buffer);
  console.log(`Created: code-snippet.png (${buffer.length} bytes)`);
}

// Generate all images
try {
  createSimpleTextImage();
  createUIMockupImage();
  createCodeSnippetImage();
  console.log('\n✅ All test images created successfully!');
} catch (error) {
  console.error('Error generating images:', error);
  process.exit(1);
}
