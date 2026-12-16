const jwt = require("jsonwebtoken");

const jwtSecret =
  process.env.JWT_SECRET ||
  (process.env.NODE_ENV === "production" ? "" : "manabench-local-development-secret");

function requireAuth(req, res, next) {
  const authorization = req.get("Authorization") || "";
  const match = authorization.match(/^Bearer (.+)$/i);
  if (!match) {
    return res.status(401).json({ error: "Sign in to access your decks." });
  }

  try {
    const payload = jwt.verify(match[1], jwtSecret);
    if (typeof payload !== "object" || typeof payload.sub !== "string") {
      return res.status(401).json({ error: "Your session is invalid. Please sign in again." });
    }
    req.userId = payload.sub;
    return next();
  } catch {
    return res.status(401).json({ error: "Your session has expired. Please sign in again." });
  }
}

function optionalAuth(req, _res, next) {
  const authorization = req.get("Authorization") || "";
  const match = authorization.match(/^Bearer (.+)$/i);
  if (!match) return next();

  try {
    const payload = jwt.verify(match[1], jwtSecret);
    if (typeof payload === "object" && typeof payload.sub === "string") {
      req.userId = payload.sub;
    }
  } catch {
    // Public deck views remain available when an optional session has expired.
  }
  return next();
}

module.exports = { requireAuth, optionalAuth, jwtSecret };
