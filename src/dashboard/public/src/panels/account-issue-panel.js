import * as webjsx from '/design/vendor/webjsx/index.js';
import { TextField, Select } from '/design/src/components/content/fields.js';
import { Alert } from '/design/src/components/content/feedback.js';
import { Btn } from '/design/src/components/shell/atoms.js';
import { schedule } from '../state.js';
import { postAccount } from '../api.js';
import { toast, failMsg } from '../toasts.js';
import { word, rawWord, rawList } from '../words.js';

const h = webjsx.createElement;

const USERNAME_RE = /^[A-Za-z0-9_-]{1,40}$/;
const STAFF_ROLE_KEY = {
    admin: 'ui.view_as_panel_role_admin',
    operator: 'ui.view_as_panel_role_operator',
};
const roleOrder = () => ['operator', 'admin', ...rawList('roles.field'), 'viewer'];

const form = { name: '', username: '', role: '', email: '', phone: '', nameErr: '', userErr: '', roleErr: '', contactErr: '', busy: false, error: null, done: null };

const roleOptions = () => roleOrder().map((r) => ({ value: r, label: roleName(r) }));

const roleName = (role) => (STAFF_ROLE_KEY[role] ? word(STAFF_ROLE_KEY[role]) : (rawWord('roles.view.' + role) ?? role));

function validate() {
    const name = form.name.trim();
    const username = form.username.trim();
    form.nameErr = name ? '' : word('ui.account_issue_name_required');
    form.userErr = !username ? word('ui.account_issue_username_required') : (USERNAME_RE.test(username) ? '' : word('ui.account_issue_username_invalid'));
    form.roleErr = roleOrder().includes(form.role) ? '' : word('ui.account_issue_role_required');
    form.contactErr = (form.email.trim() || form.phone.trim()) ? '' : word('ui.account_issue_contact_required');
    return !(form.nameErr || form.userErr || form.roleErr || form.contactErr);
}

async function submit() {
    if (form.busy) return;
    if (!validate()) { form.error = null; schedule(); return; }
    const email = form.email.trim();
    form.busy = true; form.error = null; form.done = null; schedule();
    try {
        const j = await postAccount({ display_name: form.name.trim(), username: form.username.trim(), role: form.role, email, contact_phone: form.phone.trim() });
        const acct = (j && j.account) || {};
        form.done = { username: acct.username || form.username.trim(), role: acct.role || form.role, status: acct.setup_email_status || '', email, link: (j && j.setup_link) || '' };
        form.name = ''; form.username = ''; form.email = ''; form.phone = ''; form.role = '';
        form.nameErr = ''; form.userErr = ''; form.roleErr = ''; form.contactErr = '';
    } catch (e) {
        form.error = await failMsg(e, word('ui.account_issue_failed'));
    }
    form.busy = false; schedule();
}

async function copyLink(link) {
    try {
        await navigator.clipboard.writeText(link);
        toast(word('ui.account_issue_copied'), 'ok');
    } catch {
        toast(word('ui.account_issue_copy_failed'), 'err');
    }
    schedule();
}

function statusLine(done) {
    if (done.status === 'sent') return word('ui.account_issue_status_sent', { email: done.email });
    if (done.link && done.status === 'link_only') return word('ui.account_issue_status_link_only');
    if (done.link) return word('ui.account_issue_status_not_sent_link');
    return word('ui.account_issue_status_no_link', { username: done.username });
}

function successBlock() {
    const done = form.done;
    if (!done) return null;
    return h('div', { class: 'ds-invite-fresh', key: 'account-done' },
        Alert({ kind: 'success', children: word('ui.account_issue_added', { username: done.username, role: roleName(done.role) }) }),
        h('p', { class: 'ds-invite-fresh-note' }, statusLine(done)),
        done.link ? TextField({ key: 'account-link', name: 'account-setup-link', label: word('ui.account_issue_link_label'), value: done.link, hint: word('ui.account_issue_link_hint'), onInput: () => {} }) : null,
        h('div', { class: 'ds-contact-actions' },
            done.link ? Btn({ size: 'sm', children: word('ui.account_issue_copy_link'), onClick: () => copyLink(done.link) }) : null,
            Btn({ size: 'sm', variant: 'ghost', children: word('ui.account_issue_done'), onClick: () => { form.done = null; schedule(); } })));
}

export function AccountIssue({ isAdmin }) {
    if (!isAdmin) return null;
    return h('div', { class: 'ds-account-issue', key: 'account-issue' },
        h('form', {
            class: 'ds-team-form', novalidate: true,
            onsubmit: (e) => { e.preventDefault(); submit(); },
        },
            h('h3', { class: 'ds-account-issue-title' }, word('ui.account_issue_title')),
            h('p', { class: 'ds-team-lede' }, word('ui.account_issue_lede')),
            h('div', { class: 'ds-team-row' },
                TextField({ key: 'ai-name', name: 'account-name', label: word('ui.account_issue_name_label'), value: form.name, placeholder: word('ui.account_issue_name_placeholder'), maxLength: 80, error: form.nameErr || null, onInput: (v) => { form.name = v; form.nameErr = ''; } }),
                TextField({ key: 'ai-user', name: 'account-username', label: word('ui.account_issue_username_label'), value: form.username, placeholder: word('ui.account_issue_username_placeholder'), maxLength: 40, hint: word('ui.account_issue_username_hint'), error: form.userErr || null, onInput: (v) => { form.username = v; form.userErr = ''; } }),
                Select({ key: 'ai-role', name: 'account-role', label: word('ui.account_issue_role_label'), value: form.role, placeholder: word('ui.account_issue_role_placeholder'), options: roleOptions(), hint: form.roleErr || undefined, onChange: (v) => { form.role = v; form.roleErr = ''; schedule(); } })),
            h('div', { class: 'ds-team-row' },
                TextField({ key: 'ai-email', name: 'account-email', type: 'email', label: word('ui.account_issue_email_label'), value: form.email, placeholder: word('ui.account_issue_email_placeholder'), maxLength: 254, onInput: (v) => { form.email = v; form.contactErr = ''; } }),
                TextField({ key: 'ai-phone', name: 'account-phone', type: 'tel', label: word('ui.account_issue_phone_label'), value: form.phone, placeholder: word('ui.account_issue_phone_placeholder'), maxLength: 20, onInput: (v) => { form.phone = v; form.contactErr = ''; } })),
            form.contactErr ? h('p', { class: 'ds-team-error', role: 'alert' }, form.contactErr) : h('p', { class: 'ds-team-explain' }, word('ui.account_issue_contact_hint')),
            form.error ? h('p', { class: 'ds-team-error', role: 'alert' }, form.error) : null,
            h('div', { class: 'ds-contact-actions' },
                Btn({ disabled: form.busy, children: form.busy ? word('ui.account_issue_adding') : word('ui.account_issue_submit'), onClick: () => submit() }))),
        successBlock());
}
