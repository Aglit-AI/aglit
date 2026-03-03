import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

type MobileMarkdownRendererProps = {
  content: string;
  compact?: boolean;
  maxBlocks?: number;
};

type MarkdownBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'bullet'; text: string }
  | { kind: 'numbered'; index: number; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; text: string };

const parseMarkdownBlocks = (input: string): MarkdownBlock[] => {
  const blocks: MarkdownBlock[] = [];
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  let inCode = false;
  let codeLines: string[] = [];
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length === 0) {
      return;
    }
    const text = paragraph.join(' ').trim();
    if (text.length > 0) {
      blocks.push({ kind: 'paragraph', text });
    }
    paragraph = [];
  };

  const flushCode = () => {
    if (codeLines.length === 0) {
      return;
    }
    blocks.push({ kind: 'code', text: codeLines.join('\n') });
    codeLines = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      flushParagraph();
      if (inCode) {
        flushCode();
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (trimmed.length === 0) {
      flushParagraph();
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({ kind: 'heading', level, text: headingMatch[2].trim() });
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (bulletMatch) {
      flushParagraph();
      blocks.push({ kind: 'bullet', text: bulletMatch[1].trim() });
      continue;
    }

    const numberedMatch = trimmed.match(/^(\d+)\.\s+(.+)$/);
    if (numberedMatch) {
      flushParagraph();
      blocks.push({
        kind: 'numbered',
        index: Number.parseInt(numberedMatch[1] ?? '1', 10) || 1,
        text: numberedMatch[2].trim(),
      });
      continue;
    }

    const quoteMatch = trimmed.match(/^>\s+(.+)$/);
    if (quoteMatch) {
      flushParagraph();
      blocks.push({ kind: 'quote', text: quoteMatch[1].trim() });
      continue;
    }

    paragraph.push(trimmed);
  }

  flushParagraph();
  if (inCode) {
    flushCode();
  }

  return blocks;
};

export function MobileMarkdownRenderer({
  content,
  compact = false,
  maxBlocks,
}: MobileMarkdownRendererProps) {
  const blocks = useMemo(() => {
    const parsed = parseMarkdownBlocks(content);
    return typeof maxBlocks === 'number' && maxBlocks > 0 ? parsed.slice(0, maxBlocks) : parsed;
  }, [content, maxBlocks]);

  return (
    <View style={styles.container}>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case 'heading': {
            const headingStyle =
              block.level === 1
                ? styles.heading1
                : block.level === 2
                  ? styles.heading2
                  : styles.heading3;
            return (
              <Text
                key={`heading-${index}`}
                style={[headingStyle, compact && styles.compactHeading]}
                numberOfLines={compact ? 2 : undefined}
              >
                {block.text}
              </Text>
            );
          }
          case 'bullet':
            return (
              <Text
                key={`bullet-${index}`}
                style={[styles.paragraph, compact && styles.compactParagraph]}
                numberOfLines={compact ? 2 : undefined}
              >
                {'\u2022'} {block.text}
              </Text>
            );
          case 'numbered':
            return (
              <Text
                key={`numbered-${index}`}
                style={[styles.paragraph, compact && styles.compactParagraph]}
                numberOfLines={compact ? 2 : undefined}
              >
                {block.index}. {block.text}
              </Text>
            );
          case 'quote':
            return (
              <View key={`quote-${index}`} style={styles.quote}>
                <Text
                  style={[styles.quoteText, compact && styles.compactParagraph]}
                  numberOfLines={compact ? 3 : undefined}
                >
                  {block.text}
                </Text>
              </View>
            );
          case 'code':
            return (
              <View key={`code-${index}`} style={styles.codeBlock}>
                <Text style={[styles.codeText, compact && styles.compactCode]}>{block.text}</Text>
              </View>
            );
          case 'paragraph':
          default:
            return (
              <Text
                key={`paragraph-${index}`}
                style={[styles.paragraph, compact && styles.compactParagraph]}
                numberOfLines={compact ? 3 : undefined}
              >
                {block.text}
              </Text>
            );
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 6,
  },
  heading1: {
    color: '#f8fafc',
    fontSize: 15,
    fontWeight: '700',
  },
  heading2: {
    color: '#e2e8f0',
    fontSize: 14,
    fontWeight: '700',
  },
  heading3: {
    color: '#cbd5e1',
    fontSize: 13,
    fontWeight: '600',
  },
  paragraph: {
    color: '#cbd5e1',
    fontSize: 12,
    lineHeight: 18,
  },
  quote: {
    borderLeftWidth: 2,
    borderLeftColor: '#475569',
    paddingLeft: 8,
  },
  quoteText: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 17,
  },
  codeBlock: {
    borderWidth: 1,
    borderColor: 'rgba(71,85,105,0.8)',
    borderRadius: 8,
    backgroundColor: 'rgba(15,23,42,0.9)',
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  codeText: {
    color: '#bae6fd',
    fontSize: 11,
    fontFamily: 'Menlo',
  },
  compactHeading: {
    fontSize: 12,
    lineHeight: 16,
  },
  compactParagraph: {
    fontSize: 11,
    lineHeight: 16,
  },
  compactCode: {
    fontSize: 10,
    lineHeight: 14,
  },
});
