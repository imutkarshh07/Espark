import React, { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { Avatar, AVATAR_PRESETS, AVATAR_STICKERS } from './Avatar';
import { AvatarPickError, pickAvatarFromGallery } from '../services/avatarService';

interface AvatarPickerProps {
  visible: boolean;
  currentValue?: string | null;
  name?: string | null;
  saving?: boolean;
  onPick: (value: string) => void;
  onClose: () => void;
}

/**
 * Presets, stickers, or a photo from the gallery. Nothing is saved until the
 * caller's onPick resolves, so the sheet can stay open while the save runs.
 */
export const AvatarPicker: React.FC<AvatarPickerProps> = ({
  visible,
  currentValue,
  name,
  saving = false,
  onPick,
  onClose,
}) => {
  const { colors } = useTheme();
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [readingPhoto, setReadingPhoto] = useState(false);

  const busy = saving || readingPhoto;

  const handleGallery = async () => {
    setPickerError(null);
    setReadingPhoto(true);
    try {
      const value = await pickAvatarFromGallery();
      if (value) onPick(value);
    } catch (err: any) {
      setPickerError(
        err instanceof AvatarPickError || err?.code === 'PHOTO_PERMISSION_DENIED'
          ? err.message
          : 'That photo could not be used. Please try another one.'
      );
    } finally {
      setReadingPhoto(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: colors.surface, borderColor: colors.outlineVariant }]}>
          <View style={styles.headerRow}>
            <Text style={[styles.title, { color: colors.onSurface }]}>Choose your avatar</Text>
            <TouchableOpacity accessibilityLabel="Close" onPress={onClose} disabled={busy}>
              <MaterialIcons name="close" size={22} color={colors.onSurfaceVariant} />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false}>
            <Text style={[styles.sectionLabel, { color: colors.onSurfaceVariant }]}>PRESETS</Text>
            <View style={styles.grid}>
              {AVATAR_PRESETS.map((preset) => {
                const selected = currentValue === preset.key;
                return (
                  <TouchableOpacity
                    key={preset.key}
                    style={[
                      styles.tile,
                      {
                        borderColor: selected ? colors.primary : colors.outlineVariant,
                        backgroundColor: colors.surfaceContainerLowest,
                      },
                    ]}
                    onPress={() => onPick(preset.key)}
                    disabled={busy}
                    activeOpacity={0.85}
                  >
                    <Avatar value={preset.key} size={64} name={name} />
                    <Text style={[styles.tileLabel, { color: colors.onSurface }]}>{preset.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.sectionLabel, { color: colors.onSurfaceVariant }]}>STICKERS</Text>
            <View style={styles.grid}>
              {AVATAR_STICKERS.map((sticker) => {
                const selected = currentValue === sticker.key;
                return (
                  <TouchableOpacity
                    key={sticker.key}
                    style={[
                      styles.tile,
                      {
                        borderColor: selected ? colors.primary : colors.outlineVariant,
                        backgroundColor: colors.surfaceContainerLowest,
                      },
                    ]}
                    onPress={() => onPick(sticker.key)}
                    disabled={busy}
                    activeOpacity={0.85}
                  >
                    <Avatar value={sticker.key} size={52} name={name} />
                    <Text style={[styles.tileLabel, { color: colors.onSurface }]}>{sticker.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <TouchableOpacity
              style={[styles.galleryButton, { borderColor: colors.primary }]}
              onPress={handleGallery}
              disabled={busy}
              activeOpacity={0.85}
            >
              {readingPhoto ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <MaterialIcons name="photo-library" size={18} color={colors.primary} />
              )}
              <Text style={[styles.galleryText, { color: colors.primary }]}>
                {readingPhoto ? 'Preparing your photo…' : 'Choose from gallery'}
              </Text>
            </TouchableOpacity>

            <Text style={[styles.hint, { color: colors.onSurfaceVariant }]}>
              A photo is cropped square and shrunk on your phone before it is saved.
            </Text>

            {pickerError ? (
              <Text style={[styles.error, { color: colors.error }]}>{pickerError}</Text>
            ) : null}

            {saving ? (
              <View style={styles.savingRow}>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={[styles.hint, { color: colors.onSurfaceVariant }]}>Saving your avatar…</Text>
              </View>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 26,
    maxHeight: '82%',
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 17, fontWeight: '700' },
  sectionLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8, marginTop: 18, marginBottom: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: {
    width: 96,
    alignItems: 'center',
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1.5,
    gap: 8,
  },
  tileLabel: { fontSize: 12, fontWeight: '600' },
  galleryButton: {
    marginTop: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1.5,
    borderRadius: 14,
    paddingVertical: 13,
  },
  galleryText: { fontSize: 14, fontWeight: '700' },
  hint: { fontSize: 12, marginTop: 10, lineHeight: 17 },
  error: { fontSize: 13, marginTop: 12, lineHeight: 18 },
  savingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
});

export default AvatarPicker;
