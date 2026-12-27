const appJson = require("./app.json");

/**
 * Dynamic Expo config wrapper so EAS Build reads the gitignored
 * `google-services.json` from the `GOOGLE_SERVICES_JSON` file environment
 * variable while local builds continue using `./google-services.json`.
 */
module.exports = ({ config }) => {
  const base = config ?? appJson.expo;
  return {
    ...base,
    android: {
      ...base.android,
      googleServicesFile:
        process.env.GOOGLE_SERVICES_JSON ||
        base.android?.googleServicesFile ||
        "./google-services.json",
    },
  };
};
