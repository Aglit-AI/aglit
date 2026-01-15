class MockCell {
  value: any = null;
}

class MockRow {
  private cells = new Map<number, MockCell>();

  getCell(index: number): MockCell {
    if (!this.cells.has(index)) {
      this.cells.set(index, new MockCell());
    }
    return this.cells.get(index)!;
  }
}

class MockWorksheet {
  name: string;
  private rows = new Map<number, MockRow>();

  constructor(name: string) {
    this.name = name;
  }

  getRow(index: number): MockRow {
    if (!this.rows.has(index)) {
      this.rows.set(index, new MockRow());
    }
    return this.rows.get(index)!;
  }

  getCell(row: number, col: number): MockCell {
    return this.getRow(row).getCell(col);
  }
}

class Workbook {
  creator?: string;
  created?: Date;
  title?: string;
  private worksheets: MockWorksheet[] = [];

  addWorksheet(name: string): MockWorksheet {
    const sheet = new MockWorksheet(name);
    this.worksheets.push(sheet);
    return sheet;
  }

  getWorksheet(name: string): MockWorksheet | undefined {
    return this.worksheets.find(sheet => sheet.name === name);
  }

  xlsx = {
    writeFile: async (_path: string) => undefined,
  };
}

export default {
  Workbook,
};

export { Workbook };
