import fs from 'node:fs';
import path from 'node:path';

describe('MobileEmailAuthDialog native safe-area layout', () => {
  it('owns and paints the full modal safe-area surface', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'MobileEmailAuthDialog.tsx'), 'utf8');

    expect(source).toContain('<SafeAreaView style={modalStyles.safeArea}>');
    expect(source).toContain("backgroundColor: 'rgba(0, 0, 0, 0.75)'");
    expect(source.indexOf('<SafeAreaView style={modalStyles.safeArea}>')).toBeLessThan(
      source.indexOf('<View style={styles.anywhereAccessOverlay}>')
    );
  });
});
