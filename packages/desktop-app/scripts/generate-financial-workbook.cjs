const fs = require('node:fs/promises');
const path = require('node:path');
const ExcelJS = require('exceljs');
const sharp = require('sharp');

const monthlyData = [
  ['2025-07', 1840000, 1320000, 410000],
  ['2025-08', 1915000, 1365000, 425000],
  ['2025-09', 2050000, 1430000, 451000],
  ['2025-10', 2140000, 1495000, 472000],
  ['2025-11', 2210000, 1540000, 489000],
  ['2025-12', 2335000, 1615000, 522000],
];

function formatCurrency(value) {
  return `$${Math.round(value / 1000).toLocaleString()}k`;
}

function buildChartSvg(data) {
  const width = 1200;
  const height = 720;
  const padding = { top: 70, right: 80, bottom: 90, left: 110 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const revenues = data.map((row) => row[1]);
  const expenses = data.map((row) => row[2]);
  const maxValue = Math.max(...revenues, ...expenses) * 1.08;
  const points = data.map((row, index) => {
    const x = padding.left + (chartWidth * index) / (data.length - 1);
    return {
      month: row[0],
      revenue: row[1],
      expenses: row[2],
      x,
      revenueY: padding.top + chartHeight - (row[1] / maxValue) * chartHeight,
      expensesY: padding.top + chartHeight - (row[2] / maxValue) * chartHeight,
    };
  });
  const yTicks = 5;
  const yTickLabels = Array.from({ length: yTicks + 1 }, (_, index) => {
    const value = (maxValue / yTicks) * index;
    const y = padding.top + chartHeight - (chartHeight / yTicks) * index;
    return { value, y };
  });
  const revenueLine = points.map((point) => `${point.x},${point.revenueY}`).join(' ');
  const expenseLine = points.map((point) => `${point.x},${point.expensesY}`).join(' ');

  return `
  <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#f7f4ee" />
    <rect x="24" y="24" width="${width - 48}" height="${height - 48}" rx="28" fill="#fffdf8" stroke="#d9cfbf" stroke-width="2" />
    <text x="${padding.left}" y="58" fill="#2a241d" font-family="Georgia, serif" font-size="32" font-weight="700">
      Revenue vs. Expenses
    </text>
    <text x="${padding.left}" y="92" fill="#5f5649" font-family="Arial, sans-serif" font-size="18">
      FY2026 H1 operating snapshot
    </text>
    ${yTickLabels
      .map(
        (tick) => `
      <line x1="${padding.left}" y1="${tick.y}" x2="${width - padding.right}" y2="${tick.y}" stroke="#ece4d8" stroke-width="2" />
      <text x="${padding.left - 20}" y="${tick.y + 6}" text-anchor="end" fill="#6c6255" font-family="Arial, sans-serif" font-size="16">
        ${formatCurrency(tick.value)}
      </text>`,
      )
      .join('')}
    <line x1="${padding.left}" y1="${padding.top}" x2="${padding.left}" y2="${height - padding.bottom}" stroke="#7f7364" stroke-width="2" />
    <line x1="${padding.left}" y1="${height - padding.bottom}" x2="${width - padding.right}" y2="${height - padding.bottom}" stroke="#7f7364" stroke-width="2" />
    <polyline fill="none" stroke="#15616d" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" points="${revenueLine}" />
    <polyline fill="none" stroke="#ff7d00" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" points="${expenseLine}" />
    ${points
      .map(
        (point) => `
      <circle cx="${point.x}" cy="${point.revenueY}" r="6.5" fill="#15616d" />
      <circle cx="${point.x}" cy="${point.expensesY}" r="6.5" fill="#ff7d00" />
      <text x="${point.x}" y="${height - padding.bottom + 34}" text-anchor="middle" fill="#5f5649" font-family="Arial, sans-serif" font-size="16">
        ${point.month.slice(5)}
      </text>`,
      )
      .join('')}
    <rect x="${width - 330}" y="72" width="230" height="84" rx="16" fill="#fff8ef" stroke="#e0d5c4" stroke-width="2" />
    <line x1="${width - 304}" y1="104" x2="${width - 252}" y2="104" stroke="#15616d" stroke-width="5" stroke-linecap="round" />
    <text x="${width - 236}" y="110" fill="#2a241d" font-family="Arial, sans-serif" font-size="18">Revenue</text>
    <line x1="${width - 304}" y1="136" x2="${width - 252}" y2="136" stroke="#ff7d00" stroke-width="5" stroke-linecap="round" />
    <text x="${width - 236}" y="142" fill="#2a241d" font-family="Arial, sans-serif" font-size="18">Expenses</text>
  </svg>`;
}

async function main() {
  const repoRoot = path.resolve(__dirname, '../../..');
  const artifactDir = path.join(repoRoot, 'artifacts', 'financial-data');
  const workbookPath = path.join(artifactDir, 'financial-overview.xlsx');
  const chartPath = path.join(artifactDir, 'financial-overview-chart.png');

  await fs.mkdir(artifactDir, { recursive: true });

  const chartSvg = buildChartSvg(monthlyData);
  await sharp(Buffer.from(chartSvg)).png().toFile(chartPath);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Codex';
  workbook.created = new Date();

  const summary = workbook.addWorksheet('Summary', {
    views: [{ showGridLines: false }],
  });
  const detail = workbook.addWorksheet('Monthly Data');

  summary.getCell('A1').value = 'Financial Data Overview';
  summary.getCell('A2').value = 'Illustrative six-month operating snapshot';
  summary.mergeCells('A1:H1');
  summary.mergeCells('A2:H2');
  summary.getCell('A1').font = { name: 'Aptos Display', size: 18, bold: true, color: { argb: '2A241D' } };
  summary.getCell('A2').font = { name: 'Aptos', size: 11, color: { argb: '5F5649' } };

  [
    ['Metric', 'Value'],
    ['Total Revenue', monthlyData.reduce((sum, row) => sum + row[1], 0)],
    ['Total Expenses', monthlyData.reduce((sum, row) => sum + row[2], 0)],
    ['Total EBITDA', monthlyData.reduce((sum, row) => sum + row[3], 0)],
    ['Average EBITDA Margin', monthlyData.reduce((sum, row) => sum + row[3] / row[1], 0) / monthlyData.length],
  ].forEach((row, index) => {
    summary.getRow(4 + index).values = row;
  });

  summary.getRow(4).font = { bold: true, color: { argb: 'FFFFFF' } };
  summary.getRow(4).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: '15616D' },
  };

  ['B5', 'B6', 'B7'].forEach((cellRef) => {
    summary.getCell(cellRef).numFmt = '$#,##0';
  });
  summary.getCell('B8').numFmt = '0.0%';

  summary.columns = [
    { width: 26 },
    { width: 18 },
    { width: 4 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
  ];

  const chartImageId = workbook.addImage({
    filename: chartPath,
    extension: 'png',
  });
  summary.addImage(chartImageId, {
    tl: { col: 3.2, row: 3.1 },
    ext: { width: 760, height: 456 },
  });

  detail.columns = [
    { header: 'Month', key: 'month', width: 12 },
    { header: 'Revenue', key: 'revenue', width: 15 },
    { header: 'Expenses', key: 'expenses', width: 15 },
    { header: 'EBITDA', key: 'ebitda', width: 15 },
    { header: 'EBITDA Margin', key: 'margin', width: 16 },
  ];

  monthlyData.forEach((row) => {
    detail.addRow({
      month: row[0],
      revenue: row[1],
      expenses: row[2],
      ebitda: row[3],
      margin: row[3] / row[1],
    });
  });

  detail.getRow(1).font = { bold: true, color: { argb: 'FFFFFF' } };
  detail.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: '3B4D3B' },
  };
  detail.getColumn('revenue').numFmt = '$#,##0';
  detail.getColumn('expenses').numFmt = '$#,##0';
  detail.getColumn('ebitda').numFmt = '$#,##0';
  detail.getColumn('margin').numFmt = '0.0%';
  detail.views = [{ state: 'frozen', ySplit: 1 }];

  await workbook.xlsx.writeFile(workbookPath);

  console.log(JSON.stringify({ workbookPath, chartPath }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
