function logError(event, error, context = {}) {
  const details = error instanceof Error
    ? { name: error.name, message: error.message, stack: error.stack }
    : { message: String(error) };

  console.log(JSON.stringify({
    timestamp: new Date().toISOString(),
    level: "error",
    event,
    context,
    error: details
  }));
}

module.exports = { logError };
