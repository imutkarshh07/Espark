import React from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';

interface InlineNoticeProps {
  message: string;
  onRetry?: () => void;
  retrying?: boolean;
  retryLabel?: string;
}

/**
 * One honest sentence plus a retry, for a screen whose data could not be
 * loaded. A screen that swallows a failed request renders zeros and looks like
 * an empty account, so every data screen shows this instead.
 */
export function InlineNotice({ message, onRetry, retrying = false, retryLabel = 'Retry' }: InlineNoticeProps) {
  const { colors } = useTheme();

  return (
    <View style={[styles.container, { backgroundColor: colors.errorContainer, borderColor: colors.error }]}>
      <MaterialIcons name="cloud-off" size={18} color={colors.onErrorContainer} />
      <Text style={[styles.message, { color: colors.onErrorContainer }]}>{message}</Text>
      {onRetry ? (
        <TouchableOpacity
          onPress={onRetry}
          disabled={retrying}
          accessibilityRole="button"
          style={[styles.retryButton, { borderColor: colors.onErrorContainer, opacity: retrying ? 0.6 : 1 }]}
        >
          {retrying ? (
            <ActivityIndicator size="small" color={colors.onErrorContainer} />
          ) : (
            <Text style={[styles.retryText, { color: colors.onErrorContainer }]}>{retryLabel}</Text>
          )}
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  message: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  retryButton: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    minWidth: 64,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryText: {
    fontSize: 12,
    fontWeight: '700',
  },
});
