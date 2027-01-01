import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { studyService } from './studyService';

/** Square edge of the stored avatar. Big enough for a 96 pt circle on a 3x phone. */
export const AVATAR_PIXELS = 256;

export class AvatarPickError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Opens the photo library, crops to a square and shrinks the picture on the
 * phone before it is sent anywhere. A 4 MB camera photo becomes roughly 15 KB,
 * so the profile stays small and the upload works on a slow connection.
 */
export async function pickAvatarFromGallery(): Promise<string | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    throw new AvatarPickError(
      'PHOTO_PERMISSION_DENIED',
      permission.canAskAgain
        ? 'ESpark needs access to your photos to use one as your avatar. Tap Allow when the phone asks.'
        : 'Photo access is off for ESpark. Turn it on in Settings > Apps > ESpark > Permissions, then try again.'
    );
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 1,
  });

  if (result.canceled || !result.assets?.length) return null;

  const asset = result.assets[0];
  const resized = await ImageManipulator.manipulateAsync(
    asset.uri,
    [{ resize: { width: AVATAR_PIXELS, height: AVATAR_PIXELS } }],
    { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG, base64: true }
  );

  if (!resized.base64) {
    throw new AvatarPickError('AVATAR_RESIZE_FAILED', 'That photo could not be prepared. Please try another one.');
  }

  return `data:image/jpeg;base64,${resized.base64}`;
}

/** Saves a preset key, a sticker key or an uploaded photo onto the profile. */
export async function saveAvatar(value: string | null) {
  const profile = await studyService.updateProfile({ avatar_url: value });
  return profile;
}
