'use strict';

const config = require('../config/config');
const userService = require('./userService');
const emailConfirmation = require('./emailConfirmation');

// Who may run games here, and so cost the server something: listed games with cover images,
// and the TURN relay, which is given for a game (services/iceServers.js). Accounts are cheap
// to make, so with REQUIRE_TRUSTED_GM only trusted ones may: an administrator's decision
// (users.trusted 1), an invite used at registration (also 1), or a confirmed email.
// users.trusted 0 is an administrator's no, and counts whatever the setting; NULL is undecided.
// Playing in someone else's game needs none of this.

function mayHost(user, { trustRequired = config.requireTrustedGm } = {}) {
  if (!user) return false;
  if (user.is_admin === 1 || user.trusted === 1) return true;
  if (user.trusted === 0) return false;
  return !trustRequired || !!user.email_confirmed_at;
}

const userMayHost = (userId) => mayHost(userService.findById(userId));

/** Null when the user may run games, or { error, code } saying what to do about it. */
function hostingRefusal(userId) {
  const user = userService.findById(userId);
  if (mayHost(user)) return null;
  if (user?.trusted === 0) {
    return { code: 'hosting_blocked', error: "Creating games is turned off for your account. Ask this server's administrator." };
  }
  if (!emailConfirmation.enabled()) {
    return { code: 'not_trusted', error: "Creating games here needs an invite or an administrator's approval. Ask this server's administrator." };
  }
  const address = user?.pending_email ?? user?.email;
  return {
    code: 'confirm_email',
    error: address
      ? `Confirm your email to create games: open the link mailed to ${address}. Your account page can send it again: ${config.publicUrl}/profile`
      : `To create games, add an email on your account page and confirm it: ${config.publicUrl}/profile`,
  };
}

module.exports = { mayHost, userMayHost, hostingRefusal };
