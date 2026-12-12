/**
 * Preload for runs that reach both a fake Linear and the fake It's a Plan
 * (`ttt migrate --to itsaplan` from a Linear workspace): the Linear fake
 * takes fetch first, the It's a Plan fake wraps it and passes it every
 * request to another host.
 */
import "./linear-mock.js";
import "./itsaplan-mock.js";
