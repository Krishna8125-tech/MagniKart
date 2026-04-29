const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();
const User = require('../models/user');

const BCRYPT_ROUNDS = 12;

function normalizeAnswer(value) {
    return String(value || '').trim().toLowerCase();
}

function escapeRegex(value) {
    return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

router.get('/forgot', (req, res) => {
    res.render('forgot-email', { error: '', info: '' });
});

router.post('/verify-email', async (req, res) => {
    try {
        const emailInput = String(req.body.email || '').trim();
        const user = await User.findOne({
            email: { $regex: `^${escapeRegex(emailInput)}$`, $options: 'i' }
        });

        if (!user) {
            return res.status(404).render('forgot-email', {
                error: 'User not found for that email.',
                info: ''
            });
        }

        const questions = Array.isArray(user.securityQuestions) ? user.securityQuestions : [];
        if (questions.length < 3 || questions.some(q => !q || !q.question)) {
            return res.status(400).render('forgot-email', {
                error: 'Security questions are not configured for this account.',
                info: ''
            });
        }

        req.session.resetUserId = user._id;
        req.session.resetStep = 0;
        return res.redirect('/password/verify-question');
    } catch (err) {
        console.error('Verify email error:', err);
        return res.status(500).render('forgot-email', {
            error: 'Could not start password recovery. Try again.',
            info: ''
        });
    }
});

router.get('/verify-question', async (req, res) => {
    try {
        if (req.session.resetStep === undefined || !req.session.resetUserId) {
            return res.redirect('/password/forgot');
        }

        const user = await User.findById(req.session.resetUserId).select('securityQuestions');
        if (!user) return res.redirect('/password/forgot');

        const step = Number(req.session.resetStep || 0);
        const currentQuestion = user.securityQuestions && user.securityQuestions[step];
        if (!currentQuestion || !currentQuestion.question) {
            return res.redirect('/password/forgot');
        }

        return res.render('reset-step', {
            questionText: currentQuestion.question,
            step,
            error: ''
        });
    } catch (err) {
        console.error('Verify question error:', err);
        return res.redirect('/password/forgot');
    }
});

router.post('/verify-answer', async (req, res) => {
    try {
        if (req.session.resetStep === undefined || !req.session.resetUserId) {
            return res.redirect('/password/forgot');
        }

        const user = await User.findById(req.session.resetUserId).select('securityQuestions');
        if (!user) return res.redirect('/password/forgot');

        const step = Number(req.session.resetStep || 0);
        const questionObj = user.securityQuestions && user.securityQuestions[step];
        if (!questionObj) return res.redirect('/password/forgot');

        const incoming = normalizeAnswer(req.body.answer);
        const expected = normalizeAnswer(questionObj.answer);

        if (incoming === expected) {
            if (step < 2) {
                req.session.resetStep = step + 1;
                return res.redirect('/password/verify-question');
            }
            req.session.resetVerified = true;
            return res.render('new-password-form', { error: '' });
        }

        return res.status(400).render('reset-step', {
            questionText: questionObj.question,
            step,
            error: 'Wrong answer. Please try again.'
        });
    } catch (err) {
        console.error('Verify answer error:', err);
        return res.redirect('/password/forgot');
    }
});

router.post('/update', async (req, res) => {
    try {
        if (!req.session.resetUserId || !req.session.resetVerified) {
            return res.redirect('/password/forgot');
        }

        const newPassword = String(req.body.newPassword || '');
        const confirmPassword = String(req.body.confirmPassword || '');
        if (!newPassword || newPassword.length < 8) {
            return res.status(400).render('new-password-form', {
                error: 'Password must be at least 8 characters.'
            });
        }
        if (newPassword !== confirmPassword) {
            return res.status(400).render('new-password-form', {
                error: 'Password and confirm password do not match.'
            });
        }

        const user = await User.findById(req.session.resetUserId);
        if (!user) {
            return res.redirect('/password/forgot');
        }

        user.password = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
        await user.save();

        delete req.session.resetUserId;
        delete req.session.resetStep;
        delete req.session.resetVerified;

        return res.send("Password updated successfully. <a href='/login'>Login now</a>");
    } catch (err) {
        console.error('Password update error:', err);
        return res.status(500).render('new-password-form', {
            error: 'Could not update password. Try again.'
        });
    }
});

router.get('/new-password', (req, res) => {
    if (!req.session.resetUserId || !req.session.resetVerified) {
        return res.redirect('/password/forgot');
    }
    return res.render('new-password-form', { error: '' });
});

router.get('/cancel', (req, res) => {
    delete req.session.resetUserId;
    delete req.session.resetStep;
    delete req.session.resetVerified;
    return res.redirect('/login');
});

module.exports = router;
