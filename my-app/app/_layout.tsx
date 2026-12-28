import {
  useFonts,
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans';
import { Stack, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState, LogBox } from 'react-native';
import 'react-native-reanimated';
import { Theme } from '../constants/Theme';

// Silence development noise for reduced motion and legacy New Architecture layout warnings
LogBox.ignoreLogs([
  '[Reanimated] Reduced motion setting is enabled on this device',
  'setLayoutAnimationEnabledExperimental is currently a no-op in the New Architecture.',
  'setLayoutAnimationEnabledExperimental',
]);

import { ThemeProvider, useAppTheme } from '../context/ThemeContext';
import { authService } from '../services/authService';
import { resetSessionExpiredNotice, registerSignInHandler } from '../services/sessionExpiry';
import { supabase } from '../services/supabase';

export {
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  initialRouteName: 'index',
};

// Prevent splash screen auto hide until assets are loaded
SplashScreen.preventAutoHideAsync();

function RootNavigator() {
  const { isDark, colors } = useAppTheme();
  const router = useRouter();

  // What "sign in again" means when a session expires: clear the dead session,
  // then land on the sign-in screen.
  useEffect(() => {
    registerSignInHandler(() => {
      void (async () => {
        try {
          await authService.signOut();
        } catch (e) {
          console.warn('[RootLayout] Sign out after expiry failed:', e);
        }
        resetSessionExpiredNotice();
        router.replace('/auth');
      })();
    });
    return () => registerSignInHandler(null);
  }, [router]);

  // Supabase's refresh timer stops while the app is in the background, so a
  // student who returns hours later could be holding an expired token. Restart
  // the refresh the moment the app is active again.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        supabase.auth.startAutoRefresh();
      } else {
        supabase.auth.stopAutoRefresh();
      }
    });
    return () => subscription.remove();
  }, []);

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="auth" options={{ headerShown: false }} />
        <Stack.Screen name="auth/callback" options={{ headerShown: false }} />
        <Stack.Screen name="auth/callback/oauth/consent" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="practice" options={{ headerShown: false }} />
        <Stack.Screen name="quiz" options={{ headerShown: false }} />
        <Stack.Screen name="doubt" options={{ headerShown: false }} />
        <Stack.Screen name="focus" options={{ headerShown: false }} />
        <Stack.Screen name="leaderboard" options={{ headerShown: false }} />
        <Stack.Screen name="profile" options={{ headerShown: false }} />
        <Stack.Screen name="permissions" options={{ headerShown: false }} />
        <Stack.Screen name="modal" options={{ presentation: 'modal', headerShown: false }} />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  const [loaded, error] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
    PlusJakartaSans_800ExtraBold,
  });

  useEffect(() => {
    if (error) {
      console.warn('[RootLayout] Font loading error, using system fallback:', error);
    }
  }, [error]);

  useEffect(() => {
    if (loaded || error) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [loaded, error]);

  if (!loaded && !error) {
    return null;
  }

  return (
    <ThemeProvider>
      <RootNavigator />
    </ThemeProvider>
  );
}

