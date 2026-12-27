const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const sharedRoot = path.resolve(projectRoot, "../packages/shared");

const config = getDefaultConfig(projectRoot);

// Allow Metro to watch and resolve pure TypeScript modules from packages/shared
// without restructuring the repo into hoisted root npm workspaces.
config.watchFolders = [sharedRoot];
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, "node_modules")];
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  "@krikbuzz/shared": path.resolve(sharedRoot, "src"),
};

module.exports = config;
