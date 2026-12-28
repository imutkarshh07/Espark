import { Alert } from 'react-native';

/**
 * One place that decides what an expired session looks like on screen.
 *
 * The API layer calls notifySessionExpired() when a refresh has failed, and the
 * root layout registers what "sign in again" means for the running app. Every
 * failing request in the same moment shares one notice, so a screen that fires
 * three calls does not stack three dialogs.
 */
type SignInHandler = () => void;

let signInHandler: SignInHandler | null = null;
let noticeVisible = false;

export function registerSignInHandler(handler: SignInHandler | null) {
  signInHandler = handler;
}

export function notifySessionExpired() {
  if (noticeVisible) return;
  noticeVisible = true;
  Alert.alert(
    'Session expired',
    'Please sign in again to continue.',
    [
      {
        text: 'Sign in',
        onPress: () => {
          noticeVisible = false;
          signInHandler?.();
        },
      },
    ],
    { cancelable: false }
  );
}

/** Called once a fresh session exists, so the next expiry is announced again. */
export function resetSessionExpiredNotice() {
  noticeVisible = false;
}
