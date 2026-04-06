const { __private__ } = require('./pdf-tool');

describe('PdfTool coordinate matching helpers', () => {
  it('converts image coordinates into PDF coordinates', () => {
    const point = __private__.imagePointToPdfPoint({
      imageX: 200,
      imageY: 150,
      imageWidth: 1000,
      imageHeight: 2000,
      pdfWidth: 500,
      pdfHeight: 1000,
    });

    expect(point).toEqual({
      x: 100,
      y: 925,
    });
  });

  it('prefers the widget whose rectangle contains the point', () => {
    const matches = __private__.matchWidgets({
      fields: [
        {
          name: 'field_a',
          type: 'text',
          page: 1,
          rect: { x: 10, y: 10, width: 80, height: 20 },
        },
        {
          name: 'field_b',
          type: 'text',
          page: 1,
          rect: { x: 120, y: 10, width: 80, height: 20 },
        },
      ],
      page: 1,
      pdfPoint: { x: 130, y: 15 },
      maxMatches: 5,
    });

    expect(matches[0]).toEqual(
      expect.objectContaining({
        name: 'field_b',
        reason: 'point_in_rect',
      })
    );
  });

  it('uses bounding-box overlap when a predicted box is provided', () => {
    const matches = __private__.matchWidgets({
      fields: [
        {
          name: 'top_field',
          type: 'text',
          page: 1,
          rect: { x: 10, y: 70, width: 100, height: 20 },
        },
        {
          name: 'bottom_field',
          type: 'text',
          page: 1,
          rect: { x: 10, y: 20, width: 100, height: 20 },
        },
      ],
      page: 1,
      pdfPoint: { x: 40, y: 80 },
      pdfBox: { x: 12, y: 72, width: 90, height: 18 },
      maxMatches: 5,
    });

    expect(matches[0]).toEqual(
      expect.objectContaining({
        name: 'top_field',
      })
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].score).toBeGreaterThan(0.8);
  });

  it('wraps overlay text to fit a maximum width', async () => {
    const { PDFDocument, StandardFonts } = require('pdf-lib');
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const lines = __private__.wrapOverlayText({
      text: 'Change from impermissible method to permissible depreciation method',
      maxWidth: 130,
      font,
      fontSize: 9,
    });

    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(font.widthOfTextAtSize(line, 9)).toBeLessThanOrEqual(130);
    }
  });
});
