const config = {
  appId: "com.businessos.app",
  appName: "BusinessOS",
  webDir: "dist",
  bundledWebRuntime: false,
  server: {
    androidScheme: "https",
  },
  plugins: {
    Camera: {
      presentationStyle: "popover",
    },
  },
};

export default config;
