import { API_BASE_URL } from "@/lib/config";
import { ApiError, createApiClient } from "@krikbuzz/shared/api/client";

export { ApiError };

const client = createApiClient(API_BASE_URL);

export const fetchMatches = client.fetchMatches;
export const fetchMatch = client.fetchMatch;
export const fetchBallsSince = client.fetchBallsSince;
export const signupUser = client.signupUser;
export const loginUser = client.loginUser;
export const submitPrediction = client.submitPrediction;
export const fetchMyPredictions = client.fetchMyPredictions;
export const fetchLeaderboard = client.fetchLeaderboard;
export const fetchChatHistory = client.fetchChatHistory;
export const sendChatMessage = client.sendChatMessage;
export const askMatch = client.askMatch;
