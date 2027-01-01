const profileService = require('../services/profileService');
const { successResponse, errorResponse } = require('../utils/response');

const getProfile = async (req, res, next) => {
  try {
    const profile = await profileService.getProfile(
      req.user.id,
      req.user.email,
      req.user.user_metadata || {}
    );
    return successResponse(res, profile);
  } catch (err) {
    next(err);
  }
};

// Only the fields a student may change. The body never reaches the update
// query as-is, so a stray key cannot write a column of its choosing.
const EDITABLE_PROFILE_FIELDS = ['name', 'class', 'exam', 'avatar_url'];

const pickEditableFields = (body = {}) =>
  EDITABLE_PROFILE_FIELDS.reduce((picked, field) => {
    if (Object.prototype.hasOwnProperty.call(body, field)) picked[field] = body[field];
    return picked;
  }, {});

const updateProfile = async (req, res, next) => {
  try {
    const updates = pickEditableFields(req.body);
    if (Object.keys(updates).length === 0) {
      return errorResponse(res, 'There is nothing to update.', 'VALIDATION_ERROR', 400);
    }
    const updated = await profileService.updateProfile(req.user.id, updates);
    return successResponse(res, updated, 200, 'Profile updated successfully');
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getProfile,
  updateProfile,
};
