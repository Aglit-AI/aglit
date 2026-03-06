import React from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SvgXml } from 'react-native-svg';

const VERTICAL_TRIANGLE_OVERLAY_XML = `<?xml version='1.0' encoding='UTF-8'?> <svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 700 1200'> <g transform='translate(700 0) rotate(90)'><polygon points='98.0,0.0 147.0,84.9 196.0,0.0' fill='#0f172a' fill-opacity='0.662'/><polygon points='294.0,84.9 343.0,0.0 392.0,84.9' fill='#0f172a' fill-opacity='0.623'/><polygon points='392.0,84.9 441.0,0.0 490.0,84.9' fill='#93c5fd' fill-opacity='0.337'/><polygon points='686.0,84.9 735.0,0.0 784.0,84.9' fill='#0f172a' fill-opacity='0.631'/><polygon points='686.0,0.0 735.0,84.9 784.0,0.0' fill='#e2f1ff' fill-opacity='0.275'/><polygon points='882.0,0.0 931.0,84.9 980.0,0.0' fill='#020617' fill-opacity='0.544'/><polygon points='1176.0,84.9 1225.0,0.0 1274.0,84.9' fill='#0f172a' fill-opacity='0.575'/><polygon points='245.0,169.7 294.0,84.9 343.0,169.7' fill='#e2f1ff' fill-opacity='0.392'/><polygon points='343.0,84.9 392.0,169.7 441.0,84.9' fill='#020617' fill-opacity='0.577'/><polygon points='441.0,169.7 490.0,84.9 539.0,169.7' fill='#93c5fd' fill-opacity='0.372'/><polygon points='539.0,169.7 588.0,84.9 637.0,169.7' fill='#020617' fill-opacity='0.600'/><polygon points='637.0,84.9 686.0,169.7 735.0,84.9' fill='#020617' fill-opacity='0.569'/><polygon points='931.0,169.7 980.0,84.9 1029.0,169.7' fill='#e2f1ff' fill-opacity='0.307'/><polygon points='1029.0,169.7 1078.0,84.9 1127.0,169.7' fill='#020617' fill-opacity='0.587'/><polygon points='98.0,169.7 147.0,254.6 196.0,169.7' fill='#7dd3fc' fill-opacity='0.479'/><polygon points='196.0,254.6 245.0,169.7 294.0,254.6' fill='#e2f1ff' fill-opacity='0.662'/><polygon points='294.0,169.7 343.0,254.6 392.0,169.7' fill='#1e3a8a' fill-opacity='0.322'/><polygon points='392.0,169.7 441.0,254.6 490.0,169.7' fill='#e2f1ff' fill-opacity='0.760'/><polygon points='490.0,254.6 539.0,169.7 588.0,254.6' fill='#1e3a8a' fill-opacity='0.321'/><polygon points='490.0,169.7 539.0,254.6 588.0,169.7' fill='#60a5fa' fill-opacity='0.445'/><polygon points='588.0,169.7 637.0,254.6 686.0,169.7' fill='#60a5fa' fill-opacity='0.470'/><polygon points='686.0,254.6 735.0,169.7 784.0,254.6' fill='#7dd3fc' fill-opacity='0.520'/><polygon points='686.0,169.7 735.0,254.6 784.0,169.7' fill='#1e3a8a' fill-opacity='0.402'/><polygon points='882.0,254.6 931.0,169.7 980.0,254.6' fill='#60a5fa' fill-opacity='0.391'/><polygon points='980.0,169.7 1029.0,254.6 1078.0,169.7' fill='#38bdf8' fill-opacity='0.418'/><polygon points='49.0,339.5 98.0,254.6 147.0,339.5' fill='#7dd3fc' fill-opacity='0.428'/><polygon points='49.0,254.6 98.0,339.5 147.0,254.6' fill='#93c5fd' fill-opacity='0.521'/><polygon points='147.0,254.6 196.0,339.5 245.0,254.6' fill='#e2f1ff' fill-opacity='0.682'/><polygon points='245.0,339.5 294.0,254.6 343.0,339.5' fill='#020617' fill-opacity='0.662'/><polygon points='343.0,339.5 392.0,254.6 441.0,339.5' fill='#e2f1ff' fill-opacity='0.712'/><polygon points='343.0,254.6 392.0,339.5 441.0,254.6' fill='#020617' fill-opacity='0.677'/><polygon points='441.0,254.6 490.0,339.5 539.0,254.6' fill='#7dd3fc' fill-opacity='0.526'/><polygon points='539.0,339.5 588.0,254.6 637.0,339.5' fill='#60a5fa' fill-opacity='0.478'/><polygon points='637.0,339.5 686.0,254.6 735.0,339.5' fill='#38bdf8' fill-opacity='0.382'/><polygon points='637.0,254.6 686.0,339.5 735.0,254.6' fill='#0f172a' fill-opacity='0.614'/><polygon points='833.0,339.5 882.0,254.6 931.0,339.5' fill='#1e3a8a' fill-opacity='0.437'/><polygon points='833.0,254.6 882.0,339.5 931.0,254.6' fill='#bfdbfe' fill-opacity='0.561'/><polygon points='931.0,254.6 980.0,339.5 1029.0,254.6' fill='#1e3a8a' fill-opacity='0.373'/><polygon points='1029.0,339.5 1078.0,254.6 1127.0,339.5' fill='#020617' fill-opacity='0.623'/><polygon points='1029.0,254.6 1078.0,339.5 1127.0,254.6' fill='#bfdbfe' fill-opacity='0.612'/><polygon points='98.0,339.5 147.0,424.4 196.0,339.5' fill='#e2f1ff' fill-opacity='0.672'/><polygon points='196.0,424.4 245.0,339.5 294.0,424.4' fill='#38bdf8' fill-opacity='0.451'/><polygon points='196.0,339.5 245.0,424.4 294.0,339.5' fill='#e2f1ff' fill-opacity='0.709'/><polygon points='294.0,424.4 343.0,339.5 392.0,424.4' fill='#e2f1ff' fill-opacity='0.668'/><polygon points='490.0,424.4 539.0,339.5 588.0,424.4' fill='#bfdbfe' fill-opacity='0.580'/><polygon points='588.0,424.4 637.0,339.5 686.0,424.4' fill='#0f172a' fill-opacity='0.681'/><polygon points='588.0,339.5 637.0,424.4 686.0,339.5' fill='#e2f1ff' fill-opacity='0.725'/><polygon points='686.0,339.5 735.0,424.4 784.0,339.5' fill='#60a5fa' fill-opacity='0.435'/><polygon points='784.0,424.4 833.0,339.5 882.0,424.4' fill='#bfdbfe' fill-opacity='0.596'/><polygon points='784.0,339.5 833.0,424.4 882.0,339.5' fill='#93c5fd' fill-opacity='0.554'/><polygon points='882.0,424.4 931.0,339.5 980.0,424.4' fill='#0f172a' fill-opacity='0.599'/><polygon points='980.0,339.5 1029.0,424.4 1078.0,339.5' fill='#38bdf8' fill-opacity='0.468'/><polygon points='49.0,509.2 98.0,424.4 147.0,509.2' fill='#0f172a' fill-opacity='0.647'/><polygon points='147.0,424.4 196.0,509.2 245.0,424.4' fill='#0f172a' fill-opacity='0.588'/><polygon points='245.0,509.2 294.0,424.4 343.0,509.2' fill='#0f172a' fill-opacity='0.664'/><polygon points='343.0,424.4 392.0,509.2 441.0,424.4' fill='#e2f1ff' fill-opacity='0.675'/><polygon points='441.0,509.2 490.0,424.4 539.0,509.2' fill='#60a5fa' fill-opacity='0.429'/><polygon points='441.0,424.4 490.0,509.2 539.0,424.4' fill='#1e3a8a' fill-opacity='0.384'/><polygon points='539.0,509.2 588.0,424.4 637.0,509.2' fill='#020617' fill-opacity='0.716'/><polygon points='539.0,424.4 588.0,509.2 637.0,424.4' fill='#7dd3fc' fill-opacity='0.511'/><polygon points='637.0,509.2 686.0,424.4 735.0,509.2' fill='#e2f1ff' fill-opacity='0.644'/><polygon points='735.0,509.2 784.0,424.4 833.0,509.2' fill='#0f172a' fill-opacity='0.621'/><polygon points='833.0,509.2 882.0,424.4 931.0,509.2' fill='#7dd3fc' fill-opacity='0.453'/><polygon points='833.0,424.4 882.0,509.2 931.0,424.4' fill='#e2f1ff' fill-opacity='0.709'/><polygon points='931.0,509.2 980.0,424.4 1029.0,509.2' fill='#60a5fa' fill-opacity='0.463'/><polygon points='931.0,424.4 980.0,509.2 1029.0,424.4' fill='#38bdf8' fill-opacity='0.399'/><polygon points='1029.0,424.4 1078.0,509.2 1127.0,424.4' fill='#0f172a' fill-opacity='0.644'/><polygon points='98.0,594.1 147.0,509.2 196.0,594.1' fill='#0f172a' fill-opacity='0.610'/><polygon points='196.0,594.1 245.0,509.2 294.0,594.1' fill='#93c5fd' fill-opacity='0.384'/><polygon points='294.0,594.1 343.0,509.2 392.0,594.1' fill='#0f172a' fill-opacity='0.577'/><polygon points='294.0,509.2 343.0,594.1 392.0,509.2' fill='#93c5fd' fill-opacity='0.351'/><polygon points='392.0,509.2 441.0,594.1 490.0,509.2' fill='#020617' fill-opacity='0.745'/><polygon points='490.0,594.1 539.0,509.2 588.0,594.1' fill='#020617' fill-opacity='0.658'/><polygon points='490.0,509.2 539.0,594.1 588.0,509.2' fill='#93c5fd' fill-opacity='0.503'/><polygon points='588.0,509.2 637.0,594.1 686.0,509.2' fill='#020617' fill-opacity='0.687'/><polygon points='686.0,594.1 735.0,509.2 784.0,594.1' fill='#0f172a' fill-opacity='0.491'/><polygon points='882.0,594.1 931.0,509.2 980.0,594.1' fill='#0f172a' fill-opacity='0.568'/><polygon points='882.0,509.2 931.0,594.1 980.0,509.2' fill='#020617' fill-opacity='0.694'/><polygon points='980.0,509.2 1029.0,594.1 1078.0,509.2' fill='#020617' fill-opacity='0.597'/><polygon points='147.0,679.0 196.0,594.1 245.0,679.0' fill='#e2f1ff' fill-opacity='0.292'/><polygon points='147.0,594.1 196.0,679.0 245.0,594.1' fill='#e2f1ff' fill-opacity='0.344'/><polygon points='245.0,594.1 294.0,679.0 343.0,594.1' fill='#020617' fill-opacity='0.642'/><polygon points='539.0,679.0 588.0,594.1 637.0,679.0' fill='#020617' fill-opacity='0.590'/><polygon points='735.0,594.1 784.0,679.0 833.0,594.1' fill='#020617' fill-opacity='0.668'/><polygon points='833.0,594.1 882.0,679.0 931.0,594.1' fill='#93c5fd' fill-opacity='0.352'/><polygon points='1127.0,679.0 1176.0,594.1 1225.0,679.0' fill='#e2f1ff' fill-opacity='0.348'/></g> </svg>`;

export function StartupSplash(): React.JSX.Element {
  const { width, height } = useWindowDimensions();
  const triangleWidth = Math.min(width * 0.8, 560);
  const triangleHeight = Math.min(height * 0.84, 1040);

  return (
    <View style={styles.container}>
      <SvgXml
        xml={VERTICAL_TRIANGLE_OVERLAY_XML}
        width={triangleWidth}
        height={triangleHeight}
        style={[
          styles.triangleOverlay,
          {
            marginLeft: -triangleWidth / 2,
            marginTop: -(triangleHeight * 0.53),
          },
        ]}
      />
      <Text style={styles.definition} numberOfLines={1}>
        <Text style={styles.definitionTerm}>aglit</Text>
        <Text style={styles.definitionPart}>(n.)</Text>a little agent that runs on your computer
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#071326',
    overflow: 'hidden',
    zIndex: 10,
  },
  triangleOverlay: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    opacity: 0.98,
  },
  definition: {
    position: 'absolute',
    bottom: 48,
    color: 'rgba(226, 232, 240, 0.95)',
    fontSize: 15,
    fontWeight: '500',
    letterSpacing: 0.15,
    textShadowColor: 'rgba(0, 0, 0, 0.55)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 12,
  },
  definitionTerm: {
    color: 'rgba(191, 219, 254, 0.98)',
    fontWeight: '700',
    fontStyle: 'italic',
  },
  definitionPart: {
    opacity: 0.9,
    marginLeft: 2,
    marginRight: 3,
  },
});
