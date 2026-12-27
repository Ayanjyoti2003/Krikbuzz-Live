import React from "react";
import { Image, type ImageStyle } from "react-native";

const cricketBallAsset = require("../../assets/icons/cricket_ball.png");

interface CricketBallIconProps {
  size?: number;
}

/**
 * Compact red leather cricket-ball indicator with curved white stitched seam.
 * Bundled as a supersampled PNG for consistent Android and iOS rendering with
 * zero extra dependencies, glow, or emoji fallbacks.
 */
export const CricketBallIcon = React.memo(function CricketBallIcon({
  size = 18,
}: CricketBallIconProps) {
  const style: ImageStyle = {
    width: size,
    height: size,
  };

  return (
    <Image
      source={cricketBallAsset}
      style={style}
      resizeMode="contain"
      accessibilityLabel="Current bowler"
    />
  );
});
