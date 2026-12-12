import { getCurrentAccessUser } from "#shared/utils/roleAccess.js";
import jwt from "jsonwebtoken";
import { env } from "#config/env.js";
import { failureResponse } from "#shared/utils/apiResponse.js";
import { getActiveSessionId } from "#shared/utils/activeSession.js";

export const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || "";
    const isMobile = Boolean(req.headers.ismobile) || false;
    const cookieToken = req.cookies?.access_token;
    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.split(" ")[1] : "";

    const token = cookieToken || bearerToken;

    if (!token) {
      return failureResponse(res, {
        code: 2006,
        httpStatus: 401,
        message: "Token required"
      });
    }

    const decoded = jwt.verify(token, env.jwtSecret);

    if (!decoded.active_session_id) {
      return failureResponse(res, {
        code: 2007,
        httpStatus: 401,
        message: "Session expired. Please login again."
      });
    }

    const activeSessionId = await getActiveSessionId(decoded.user_id, isMobile);
    if (!activeSessionId || activeSessionId !== decoded.active_session_id) {
      return failureResponse(res, {
        code: 2009,
        httpStatus: 401,
        message: "Session Expired."
      });
    }
    const currentUser = await getCurrentAccessUser(decoded.user_id);
    if (!currentUser)
      return failureResponse(res, {
        code: 2007,
        httpStatus: 401,
        message: "User or role is inactive"
      });
    req.user = { ...decoded, ...currentUser };

    return next();
  } catch (error) {
    console.error(error);
    return failureResponse(res, {
      code: 2007,
      httpStatus: 401,
      message: "Invalid or expired token"
    });
  }
};
