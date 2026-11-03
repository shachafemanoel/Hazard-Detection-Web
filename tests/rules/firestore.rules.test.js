// Firestore security rules tests. Run from this folder: `npm install && npm test`
// (needs firebase-tools and Java for the Firestore emulator).

import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, GeoPoint, serverTimestamp } from 'firebase/firestore';

let env;

const validReport = () => ({
    id: 1,
    hazardType: 'Pothole',
    date: '03/11/2026, 10:00',
    coordinate: new GeoPoint(32.08, 34.78),
    address: 'Test street',
    imageUrl: 'https://res.cloudinary.com/demo/image/upload/x.jpg',
    reportedBy: 'Alice',
    status: 'new',
});

before(async () => {
    env = await initializeTestEnvironment({
        projectId: 'demo-hazard',
        firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
    });
});

after(() => env.cleanup());

beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users/admin'), { type: 'admin', email: 'admin@example.com' });
        await setDoc(doc(ctx.firestore(), 'users/bob'), { type: 'user', email: 'bob@example.com' });
        await setDoc(doc(ctx.firestore(), 'reports/r1'), validReport());
    });
});

const db = (uid) => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();

describe('users', () => {
    test('web registration creates a plain user', () =>
        assertSucceeds(setDoc(doc(db('alice'), 'users/alice'), {
            username: 'alice', email: 'alice@example.com', createdAt: serverTimestamp(), type: 'user',
        })));

    test('iOS registration creates a plain user', () =>
        assertSucceeds(setDoc(doc(db('alice'), 'users/alice'), {
            type: 'user', email: 'alice@example.com', displayName: 'Alice',
        })));

    test('cannot self-register as admin', () =>
        assertFails(setDoc(doc(db('alice'), 'users/alice'), { email: 'alice@example.com', type: 'admin' })));

    test('cannot create a user doc without a role', () =>
        assertFails(setDoc(doc(db('alice'), 'users/alice'), { email: 'alice@example.com' })));

    test('cannot create another user\'s doc', () =>
        assertFails(setDoc(doc(db('alice'), 'users/mallory'), { type: 'user' })));

    test('cannot promote self via update', () =>
        assertFails(updateDoc(doc(db('bob'), 'users/bob'), { type: 'admin' })));

    test('can update own display fields', () =>
        assertSucceeds(updateDoc(doc(db('bob'), 'users/bob'), { username: 'bobby' })));

    test('cannot read another user', () => assertFails(getDoc(doc(db('bob'), 'users/admin'))));

    test('admin can read any user', () => assertSucceeds(getDoc(doc(db('admin'), 'users/bob'))));
});

describe('reports', () => {
    test('signed-in user can create a valid report', () =>
        assertSucceeds(setDoc(doc(db('bob'), 'reports/r2'), validReport())));

    test('iOS report with detection fields is accepted', () =>
        assertSucceeds(setDoc(doc(db('bob'), 'reports/client-123'), {
            ...validReport(), clientReportId: 'client-123', createdAt: 1793700000000, queuedAt: 1793700000000,
            uploadAttempts: 1, description: 'note', detectedLabel: 'pothole', detectionConfidence: 0.9,
            detectionSource: 'coreml', detectionBoundingBox: { x: 0, y: 0, width: 1, height: 1 },
        })));

    test('iOS multi-detection and session post-processing fields are accepted', () =>
        assertSucceeds(setDoc(doc(db('bob'), 'reports/r3'), {
            ...validReport(), createdAt: 1793700000000, source: 'live', timestamp: new Date(),
            speedMetersPerSecond: 4.2, heading: 90, horizontalAccuracy: 5, imageWidth: 1920, imageHeight: 1080,
            modelVersion: 'yolo26n', primaryLabel: 'pothole', primaryConfidence: 0.8,
            detections: [{ label: 'pothole', confidence: 0.8, boundingBox: { x: 0, y: 0, width: 1, height: 1 } }],
            sourceSessionId: 'session-1', sourceCandidateIds: ['c1'], effectiveThreshold: 0.5,
            gateReasons: ['roi'], postProcessed: true,
        })));

    test('report must carry an address and a reporter', async () => {
        const { address, ...noAddress } = validReport();
        await assertFails(setDoc(doc(db('bob'), 'reports/r2'), noAddress));
        await assertFails(setDoc(doc(db('bob'), 'reports/r2'), { ...validReport(), reportedBy: '' }));
    });

    test('createdAt must be a number when present', () =>
        assertFails(setDoc(doc(db('bob'), 'reports/r2'), { ...validReport(), createdAt: 'yesterday' })));

    test('anonymous caller cannot create a report', () =>
        assertFails(setDoc(doc(db(null), 'reports/r2'), validReport())));

    test('cannot create a report with a non-new status', () =>
        assertFails(setDoc(doc(db('bob'), 'reports/r2'), { ...validReport(), status: 'resolved' })));

    test('cannot add unknown fields', () =>
        assertFails(setDoc(doc(db('bob'), 'reports/r2'), { ...validReport(), isVerified: true })));

    test('coordinate must be a GeoPoint', () =>
        assertFails(setDoc(doc(db('bob'), 'reports/r2'), { ...validReport(), coordinate: 'here' })));

    test('user cannot update or delete reports', async () => {
        await assertFails(updateDoc(doc(db('bob'), 'reports/r1'), { status: 'resolved' }));
        await assertFails(deleteDoc(doc(db('bob'), 'reports/r1')));
    });

    test('admin can update and delete reports', async () => {
        await assertSucceeds(updateDoc(doc(db('admin'), 'reports/r1'), { status: 'resolved' }));
        await assertSucceeds(deleteDoc(doc(db('admin'), 'reports/r1')));
    });
});

describe('metadata/reportCounter', () => {
    const counter = (uid) => doc(db(uid), 'metadata/reportCounter');

    test('first report creates the counter at 1', () => assertSucceeds(setDoc(counter('bob'), { count: 1 })));

    test('cannot create the counter at an arbitrary value', () =>
        assertFails(setDoc(counter('bob'), { count: 999 })));

    test('can advance the counter by one', async () => {
        await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'metadata/reportCounter'), { count: 5 }));
        await assertSucceeds(setDoc(counter('bob'), { count: 6 }));
    });

    test('web replace and iOS merge both work when the counter has extra fields', async () => {
        await env.withSecurityRulesDisabled((ctx) =>
            setDoc(doc(ctx.firestore(), 'metadata/reportCounter'), { count: 5, legacy: 'x' }));
        await assertSucceeds(setDoc(counter('bob'), { count: 6 }));
        await env.withSecurityRulesDisabled((ctx) =>
            setDoc(doc(ctx.firestore(), 'metadata/reportCounter'), { count: 6, legacy: 'x' }));
        await assertSucceeds(setDoc(counter('bob'), { count: 7 }, { merge: true }));
        await assertFails(setDoc(counter('bob'), { count: 8, legacy: 'y' }, { merge: true }));
    });

    test('cannot reset or jump the counter', async () => {
        await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'metadata/reportCounter'), { count: 5 }));
        await assertFails(setDoc(counter('bob'), { count: 0 }));
        await assertFails(setDoc(counter('bob'), { count: 50 }));
    });

    test('other metadata docs are closed', () =>
        assertFails(setDoc(doc(db('bob'), 'metadata/anything'), { x: 1 })));

    test('anonymous caller cannot read the counter', () => assertFails(getDoc(counter(null))));
});
