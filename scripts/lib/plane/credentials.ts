import { PLANE_API_KEY } from "../credential-names.js";
import { PlaneHttp, type PlaneScope } from "./http.js";

export function planeHttp(scope: PlaneScope): PlaneHttp {
	return new PlaneHttp(scope, process.env[PLANE_API_KEY]);
}
