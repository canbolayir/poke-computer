function timestamp() {
  return new Date().toISOString().slice(11, 19);
}

export function createLogger(scope = null) {
  return (message) => {
    const label = scope ? ` [${scope}]` : "";
    console.log(`[${timestamp()}]${label} ${message}`);
  };
}
