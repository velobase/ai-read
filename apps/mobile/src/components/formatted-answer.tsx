import { memo, useMemo, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useApp } from '../context';

export type InlineCitation = {
  id: string;
  chapter: string;
  label: string;
  onPress: () => void;
};

type Token =
  | { type: 'text'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'italic'; value: string }
  | { type: 'code'; value: string }
  | { type: 'citation'; label: string; citations: InlineCitation[] };

function tokenizeInline(
  line: string,
  citationLookup: Map<string, InlineCitation>,
): Token[] {
  const tokens: Token[] = [];
  // Matches **bold**, `code`, *italic*, or [citation] without leaking raw asterisks.
  const pattern = /(\*\*[^*]+?\*\*|`[^`\n]+?`|\*(?!\s)[^*\n]+?(?<!\s)\*|\[[^\[\]\r\n]+\])/gu;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > last) tokens.push({ type: 'text', value: line.slice(last, idx) });
    const raw = match[0];
    if (raw.startsWith('**') && raw.endsWith('**') && raw.length > 4) {
      tokens.push({ type: 'bold', value: raw.slice(2, -2) });
    } else if (raw.startsWith('`') && raw.endsWith('`') && raw.length > 2) {
      tokens.push({ type: 'code', value: raw.slice(1, -1) });
    } else if (raw.startsWith('*') && raw.endsWith('*') && raw.length > 2) {
      tokens.push({ type: 'italic', value: raw.slice(1, -1) });
    } else if (raw.startsWith('[') && raw.endsWith(']')) {
      const inner = raw.slice(1, -1).trim();
      const parts = citationLookup.has(inner)
        ? [inner]
        : inner.split(/[,，;；]/u).map((s) => s.trim());
      const resolved = parts
        .map((part) => citationLookup.get(part))
        .filter((item): item is InlineCitation => Boolean(item));
      if (resolved.length) {
        tokens.push({ type: 'citation', label: raw, citations: resolved });
      } else {
        tokens.push({ type: 'text', value: raw });
      }
    } else {
      tokens.push({ type: 'text', value: raw });
    }
    last = idx + raw.length;
  }
  if (last < line.length) tokens.push({ type: 'text', value: line.slice(last) });
  return tokens;
}

/**
 * Clean Markdown renderer for reading answers and contextual explanations.
 * Renders valid [passageId] references as tappable inline pills that jump straight to the source.
 */
export const FormattedAnswer = memo(function FormattedAnswer({
  text,
  citations = [],
  compact = false,
}: {
  text: string;
  citations?: InlineCitation[];
  compact?: boolean;
}) {
  const { colors } = useApp();

  const citationLookup = useMemo(() => {
    const map = new Map<string, InlineCitation>();
    for (const item of citations) {
      map.set(item.id, item);
      map.set(`${item.chapter}.${item.id}`, item);
      map.set(`${item.chapter.slice(0, 200)}.${item.id}`, item);
    }
    return map;
  }, [citations]);

  const blocks = useMemo(() => text.replace(/\r\n/g, '\n').split(/\n\s*\n/), [text]);
  const fontSize = compact ? 14.5 : 15.5;
  const lineHeight = compact ? 23 : 25;

  const renderInline = (content: string, keyPrefix: string): ReactNode[] => {
    const tokens = tokenizeInline(content, citationLookup);
    return tokens.flatMap((token, i) => {
      const key = `${keyPrefix}-${i}`;
      if (token.type === 'bold') {
        return (
          <Text key={key} style={{ fontWeight: '600', color: colors.ink }}>
            {token.value}
          </Text>
        );
      }
      if (token.type === 'italic') {
        return (
          <Text key={key} style={{ fontStyle: 'italic' }}>
            {token.value}
          </Text>
        );
      }
      if (token.type === 'code') {
        return (
          <Text
            key={key}
            style={{
              fontFamily: 'Menlo',
              fontSize: fontSize - 2,
              backgroundColor: colors.soft,
              color: colors.ink,
            }}
          >
            {` ${token.value} `}
          </Text>
        );
      }
      if (token.type === 'citation') {
        return token.citations.map((item, j) => (
          <Text
            key={`${key}-c-${j}`}
            accessibilityRole="link"
            onPress={item.onPress}
            style={{
              color: colors.accent,
              fontSize: fontSize - 2.5,
              fontWeight: '600',
              backgroundColor: colors.soft,
            }}
          >
            {` ${item.label} `}
          </Text>
        ));
      }
      return <Text key={key}>{token.value}</Text>;
    });
  };

  return (
    <View style={{ gap: compact ? 8 : 11 }}>
      {blocks.map((rawBlock, index) => {
        const block = rawBlock.trim();
        if (!block) return null;
        const headingMatch = block.match(/^(#{1,6})\s+([\s\S]+)$/);
        if (headingMatch) {
          return (
            <Text
              key={index}
              selectable
              style={{
                color: colors.ink,
                fontSize: fontSize + 1,
                lineHeight: lineHeight + 1,
                fontWeight: '600',
                marginTop: index > 0 ? 4 : 0,
              }}
            >
              {renderInline(headingMatch[2], `h-${index}`)}
            </Text>
          );
        }
        const quote = /^>\s?/m.test(block);
        if (quote) {
          const cleaned = block.replace(/^>\s?/gm, '');
          return (
            <View
              key={index}
              style={{
                borderLeftWidth: 2,
                borderColor: colors.accent,
                paddingLeft: 11,
                paddingVertical: 2,
              }}
            >
              <Text selectable style={{ color: colors.muted, fontSize, lineHeight }}>
                {renderInline(cleaned, `q-${index}`)}
              </Text>
            </View>
          );
        }
        const lines = block.split('\n');
        const isList = lines.every((l) => /^\s*(?:[-*+]|\d+\.)\s+/.test(l));
        if (isList) {
          return (
            <View key={index} style={{ gap: 5 }}>
              {lines.map((line, li) => {
                const ordered = line.match(/^\s*(\d+\.)\s+([\s\S]+)$/);
                const bullet = line.match(/^\s*[-*+]\s+([\s\S]+)$/);
                const marker = ordered ? ordered[1] : '•';
                const body = ordered ? ordered[2] : bullet ? bullet[1] : line;
                return (
                  <View key={li} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                    <Text style={{ color: colors.muted, fontSize, lineHeight, minWidth: 14 }}>
                      {marker}
                    </Text>
                    <Text selectable style={{ flex: 1, color: colors.ink, fontSize, lineHeight }}>
                      {renderInline(body, `l-${index}-${li}`)}
                    </Text>
                  </View>
                );
              })}
            </View>
          );
        }
        return (
          <Text key={index} selectable style={{ color: colors.ink, fontSize, lineHeight }}>
            {renderInline(block, `p-${index}`)}
          </Text>
        );
      })}
    </View>
  );
});
