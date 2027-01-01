import React from 'react';
import { Image, StyleSheet, Text, View, ViewStyle } from 'react-native';

/**
 * One avatar, wherever it is shown.
 *
 * The value stored on the profile is either a preset, a sticker, an uploaded
 * photo, or nothing at all:
 *   preset:male | preset:female
 *   sticker:<name>
 *   https://... (a Google profile photo)
 *   data:image/jpeg;base64,... (a photo resized on the phone before upload)
 * When nothing is stored the avatar is the student's initials, never a stock
 * photo of somebody else.
 */
export type AvatarPresetKey = 'preset:male' | 'preset:female';

export const AVATAR_PRESETS: { key: AvatarPresetKey; label: string; emoji: string; background: string }[] = [
  { key: 'preset:male', label: 'Male', emoji: '👨‍🎓', background: '#DCE7FF' },
  { key: 'preset:female', label: 'Female', emoji: '👩‍🎓', background: '#FFE1EA' },
];

export const AVATAR_STICKERS: { key: string; label: string; emoji: string; background: string }[] = [
  { key: 'sticker:owl', label: 'Owl', emoji: '🦉', background: '#EDE4FF' },
  { key: 'sticker:panda', label: 'Panda', emoji: '🐼', background: '#E4F0FF' },
  { key: 'sticker:rocket', label: 'Rocket', emoji: '🚀', background: '#FFEAD9' },
  { key: 'sticker:books', label: 'Books', emoji: '📚', background: '#E6F5EA' },
  { key: 'sticker:target', label: 'Target', emoji: '🎯', background: '#FFE7E7' },
  { key: 'sticker:star', label: 'Star', emoji: '🌟', background: '#FFF6D6' },
];

const PRESET_BY_KEY = new Map(AVATAR_PRESETS.map((item) => [item.key, item]));
const STICKER_BY_KEY = new Map(AVATAR_STICKERS.map((item) => [item.key, item]));

export const isPresetAvatar = (value?: string | null): boolean =>
  Boolean(value && PRESET_BY_KEY.has(value));
export const isStickerAvatar = (value?: string | null): boolean =>
  Boolean(value && STICKER_BY_KEY.has(value));

const initialsFor = (name?: string | null): string => {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ES';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

interface AvatarProps {
  value?: string | null;
  name?: string | null;
  size?: number;
  borderColor?: string;
  backgroundColor?: string;
  textColor?: string;
  style?: ViewStyle;
}

export const Avatar: React.FC<AvatarProps> = ({
  value,
  name,
  size = 44,
  borderColor,
  backgroundColor = '#EFE7DE',
  textColor = '#4A3B31',
  style,
}) => {
  const frame: ViewStyle = {
    width: size,
    height: size,
    borderRadius: size / 2,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor,
    ...(borderColor ? { borderWidth: 2, borderColor } : null),
  };

  const preset = value ? PRESET_BY_KEY.get(value) : undefined;
  const sticker = value ? STICKER_BY_KEY.get(value) : undefined;

  if (preset || sticker) {
    const art = preset || sticker!;
    return (
      <View style={[frame, { backgroundColor: art.background }, style]}>
        <Text style={{ fontSize: size * 0.52, lineHeight: size * 0.72 }}>{art.emoji}</Text>
      </View>
    );
  }

  if (value && (value.startsWith('http') || value.startsWith('data:image'))) {
    return (
      <View style={[frame, style]}>
        <Image source={{ uri: value }} style={styles.image} resizeMode="cover" />
      </View>
    );
  }

  return (
    <View style={[frame, style]}>
      <Text style={{ fontSize: size * 0.34, fontWeight: '700', color: textColor }}>
        {initialsFor(name)}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  image: { width: '100%', height: '100%' },
});

export default Avatar;
