import React from "react";
import { Image, type ImageStyle } from "react-native";

const profileSilhouetteAsset = require("../../assets/icons/profile_silhouette.png");

interface ProfileIconProps {
  color: string;
  size?: number;
}

/**
 * Polished anti-aliased person silhouette icon bundled locally (zero extra deps).
 * Tinted dynamically via `tintColor` to match signed-in and signed-out states.
 */
export const ProfileIcon = React.memo(function ProfileIcon({
  color,
  size = 24,
}: ProfileIconProps) {
  const style: ImageStyle = {
    width: size,
    height: size,
    tintColor: color,
  };

  return (
    <Image
      source={profileSilhouetteAsset}
      style={style}
      resizeMode="contain"
      accessible={false}
    />
  );
});
