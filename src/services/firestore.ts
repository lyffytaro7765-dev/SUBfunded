import {
  collection,
  getDocs,
  getDoc,
  doc,
  query,
  where,
  orderBy,
  limit,
  writeBatch,
  serverTimestamp,
  Timestamp,
  setDoc,
  updateDoc,
  runTransaction,
  DocumentSnapshot,
  deleteDoc,
  startAfter,
} from 'firebase/firestore';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { auth, db, getSecondaryAuth } from '../config/firebase';
import {
  Member,
  Group,
  YearConfig,
  MemberYearSubscription,
  PaymentRecord,
  Qitta,
  MarriageAid,
  Expense,
  ExpenseCategory,
  FundSettings,
  SystemUser,
  SessionUser,
  PageId,
  CashTransaction,
  CashTransactionCategory,
  CashTransactionDirection,
  Due,
  DueType,
  AuditLog,
  Notification,
  NotificationType,
} from '../types';
import { toHalalas, fromHalalas, isFutureScheduledYear, isEligibleForFund, getTodayIsoDate } from '../utils/formatters';
import { AppAction, assertAuthorized, isFundManager, sanitizePermissionsForRole } from './rbac';

let activeActor: SystemUser | null = null;

export function setCurrentActor(actor: SystemUser | null): void {
  activeActor = actor;
}

export function getCurrentActor(): SystemUser | null {
  return activeActor;
}

function enforceServiceAuth(action: AppAction, targetGroupId?: string | null): void {
  if (activeActor) {
    const res = assertAuthorized(activeActor, action, targetGroupId);
    if (!res.ok) {
      throw new Error(res.error);
    }
    return;
  }
  if (!auth.currentUser) {
    throw new Error('غير مصرح: يجب تسجيل الدخول لتنفيذ هذا الإجراء.');
  }
}

export interface MemberDirectoryEntry {
  id: string;
  name: string;
  groupId: string;
  groupName: string;
  memberStatus: 'نشط' | 'موقوف';
  isEligible?: boolean;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  errors: string[];
  details: string[];
}

function toMember(docSnap: any): Member {
  const data = docSnap.data();
  const joinDate =
    typeof data.join_date === 'string' && data.join_date
      ? data.join_date
      : data.join_date?.toDate?.()?.toISOString().split('T')[0] ??
        data.created_at?.toDate?.()?.toISOString().split('T')[0] ??
        '';
  const createdAt =
    typeof data.created_at === 'string' && data.created_at
      ? data.created_at
      : data.created_at?.toDate?.()?.toISOString() ??
        (joinDate ? `${joinDate}T00:00:00.000Z` : '');

  return {
    id: docSnap.id,
    serial: data.serial,
    name: data.name ?? '',
    nationalId: String(data.national_id ?? ''),
    birthDate:
      typeof data.birth_date === 'string'
        ? data.birth_date
        : data.birth_date?.toDate?.()?.toISOString().split('T')[0] ?? '',
    groupId: data.group_id ?? '',
    groupName: data.group_name ?? '',
    joinDate,
    createdAt,
    memberStatus: data.member_status ?? 'نشط',
    subscriptionStatus: data.subscription_status ?? 'متأخر',
    phone: data.phone,
  };
}

function toGroup(docSnap: any): Group {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    name: data.name ?? '',
    leaderId: data.leader_id ?? data.leaderId ?? '',
    leaderUserId: data.leader_user_id ?? data.leaderUserId ?? undefined,
    leaderName: data.leader_name ?? data.leaderName ?? '',
    description: data.description ?? '',
    status: data.status === 'مؤرشفة' ? 'مؤرشفة' : 'نشط',
    createdAt:
      typeof data.created_at === 'string'
        ? data.created_at
        : data.created_at?.toDate?.()?.toISOString().split('T')[0] ?? '',
  };
}

function toYearConfig(docSnap: any): YearConfig {
  const data = docSnap.data();
  return {
    year: data.year,
    foundingFee: data.founding_fee,
    monthlyFee: data.monthly_fee,
    monthsCount: data.months_count ?? 12,
  };
}

function toSubscription(docSnap: any): MemberYearSubscription {
  const data = docSnap.data();
  return {
    memberId: data.member_id,
    year: data.year,
    foundingStatus: data.founding_status,
    foundingPaidAmount: fromHalalas(data.founding_paid_halalas ?? 0),
    months: data.months ?? Array(12).fill('overdue'),
    monthPaidAmounts: (data.month_paid_halalas ?? Array(12).fill(0)).map((v: number) => fromHalalas(v)),
  };
}

function toPayment(docSnap: any): PaymentRecord {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    memberId: data.member_id,
    memberName: data.member_name,
    nationalId: data.national_id,
    groupId: data.group_id,
    groupName: data.group_name,
    year: data.year,
    monthsLabel: data.months_label,
    allocatedToFounding: fromHalalas(data.allocated_to_founding_halalas ?? 0),
    allocatedMonthIndices: data.allocated_month_indices,
    dueAmount: fromHalalas(data.due_halalas_snapshot ?? 0),
    amount: fromHalalas(data.amount_halalas),
    remainingAmount: fromHalalas(data.remaining_halalas_snapshot ?? 0),
    paymentMethod: data.payment_method,
    date: data.date,
    status: data.status,
    notes: data.notes ?? '',
    idempotencyKey: data.idempotency_key,
    createdAt: data.created_at?.toDate?.()?.toISOString(),
  };
}

function toQitta(docSnap: any): Qitta {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    name: data.name,
    reason: data.reason,
    description: data.description,
    createdAt: data.created_at?.toDate?.()?.toISOString().split('T')[0] ?? '',
    totalAmount: fromHalalas(data.total_amount_halalas),
    distributionMode: data.distribution_mode,
    status: data.status,
    participants: (data.participants ?? []).map((p: any) => ({
      memberId: p.member_id,
      memberName: p.member_name,
      shareAmount: fromHalalas(p.share_amount_halalas),
      paidAmount: fromHalalas(p.paid_amount_halalas),
      status: p.status,
    })),
  };
}

function toMarriageAid(docSnap: any): MarriageAid {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    memberId: data.member_id,
    memberName: data.member_name,
    nationalId: data.national_id,
    birthDate: data.birth_date,
    amount: fromHalalas(data.amount_halalas),
    dueDate: data.due_date,
    disbursementDate: data.disbursement_date,
    status: data.status,
    notes: data.notes ?? '',
  };
}

function toExpense(docSnap: any): Expense {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    operationNumber: data.operation_number,
    year: data.year,
    title: data.title,
    reason: data.reason,
    category: data.category,
    amount: fromHalalas(data.amount_halalas),
    balanceBefore: fromHalalas(data.balance_before_halalas),
    balanceAfter: fromHalalas(data.balance_after_halalas),
    date: data.date,
    recordedBy: data.recorded_by,
    notes: data.notes ?? '',
  };
}

function toSettings(docSnap: any): FundSettings {
  const data = docSnap.data();
  return {
    fundName: data.fund_name,
    subName: data.sub_name,
    currency: data.currency,
    city: data.city,
    notifyOnPayment: data.notify_on_payment ?? true,
    notifyOnOverdue: data.notify_on_overdue ?? true,
    notifyOnMarriageAid: data.notify_on_marriage_aid ?? true,
    monthlyReminderDay: data.monthly_reminder_day ?? 25,
    compactTables: data.compact_tables ?? false,
  };
}

function toSystemUser(docSnap: any): SystemUser {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    name: data.name,
    username: data.username,
    role: data.role,
    groupId: data.group_id || undefined,
    groupName: data.group_name ?? '',
    linkedMemberId: data.linked_member_id || undefined,
    linkedMemberName: data.linked_member_name || undefined,
    permissions: (data.permissions ?? []) as PageId[],
    status: data.status,
    createdAt: data.created_at?.toDate?.()?.toISOString().split('T')[0] ?? '',
    password: undefined,
  };
}

function toMemberDirectory(docSnap: any): MemberDirectoryEntry {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    name: data.name,
    groupId: data.group_id,
    groupName: data.group_name,
    memberStatus: data.member_status,
    isEligible: data.is_eligible !== undefined ? Boolean(data.is_eligible) : true,
  };
}

function toCashTransaction(docSnap: any): CashTransaction {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    direction: data.direction,
    category: data.category,
    amount: data.amount_halalas ? data.amount_halalas / 100 : 0,
    amountHalalas: data.amount_halalas ?? 0,
    date: data.date,
    year: data.year,
    memberId: data.member_id,
    memberName: data.member_name,
    groupId: data.group_id,
    groupName: data.group_name,
    sourceType: data.source_type,
    sourceId: data.source_id,
    description: data.description ?? '',
    notes: data.notes ?? '',
    recordedBy: data.recorded_by ?? '',
    idempotencyKey: data.idempotency_key ?? '',
    createdAt: data.created_at,
  };
}

function toDue(docSnap: any): Due {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    memberId: data.member_id,
    memberName: data.member_name,
    nationalId: data.national_id,
    groupId: data.group_id,
    groupName: data.group_name,
    year: data.year,
    type: data.type,
    monthKey: data.month_key,
    amountDue: fromHalalas(data.amount_due_halalas ?? 0),
    amountPaid: fromHalalas(data.amount_paid_halalas ?? 0),
    amountRemaining: fromHalalas(data.amount_remaining_halalas ?? 0),
    amountDueHalalas: data.amount_due_halalas ?? 0,
    amountPaidHalalas: data.amount_paid_halalas ?? 0,
    amountRemainingHalalas: data.amount_remaining_halalas ?? 0,
    status: data.status,
    createdAt: data.created_at?.toDate?.()?.toISOString() ?? '',
    updatedAt: data.updated_at?.toDate?.()?.toISOString() ?? '',
  };
}

function toNotification(docSnap: any): Notification {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    recipientUserId: data.recipient_user_id,
    type: data.type,
    priority: data.priority ?? 'normal',
    title: data.title,
    description: data.description,
    entityType: data.entity_type,
    entityId: data.entity_id,
    createdAt: data.created_at?.toDate?.() ?? new Date(),
    read: data.read ?? false,
    readAt: data.read_at?.toDate?.(),
    dedupeKey: data.dedupe_key,
    actionUrl: data.action_url,
    metadata: data.metadata,
  };
}

export const firestoreService = {
  async listMembers(params?: { groupId?: string }): Promise<Member[]> {
    const effectiveGroupId =
      activeActor?.role === 'رئيس المجموعة' ? activeActor.groupId : params?.groupId;
    enforceServiceAuth('member:read', params?.groupId ?? effectiveGroupId);
    const membersRef = collection(db, 'members');
    let q = query(membersRef, orderBy('serial'));
    if (effectiveGroupId) {
      q = query(membersRef, where('group_id', '==', effectiveGroupId), orderBy('serial'));
    }
    const snap = await getDocs(q);
    return snap.docs.map(toMember);
  },

  async listGroups(): Promise<Group[]> {
    enforceServiceAuth('group:read');
    if (activeActor?.role === 'رئيس المجموعة') {
      if (!activeActor.groupId) return [];
      const ownGroup = await this.getGroupById(activeActor.groupId);
      return ownGroup ? [ownGroup] : [];
    }
    const groupsRef = collection(db, 'groups');
    const q = query(groupsRef, orderBy('created_at', 'desc'));
    const snap = await getDocs(q);
    return snap.docs
      .filter((d) => d.data().status !== 'معطلة')
      .map(toGroup);
  },

  async getGroupById(groupId: string): Promise<Group | null> {
    enforceServiceAuth('group:read', groupId);
    const snap = await getDoc(doc(db, 'groups', groupId));
    if (!snap.exists() || snap.data().status === 'معطلة') return null;
    return toGroup(snap);
  },

  async listYearConfigs(): Promise<YearConfig[]> {
    if (!activeActor && !auth.currentUser) {
      throw new Error('غير مصرح: يجب تسجيل الدخول.');
    }
    const configsRef = collection(db, 'year_configs');
    const q = query(configsRef, orderBy('year'));
    const snap = await getDocs(q);
    return snap.docs.map(toYearConfig);
  },

  async listSubscriptions(params?: { groupId?: string }): Promise<MemberYearSubscription[]> {
    const effectiveGroupId =
      activeActor?.role === 'رئيس المجموعة' ? activeActor.groupId : params?.groupId;
    enforceServiceAuth('subscription:read', params?.groupId ?? effectiveGroupId);
    const subsRef = collection(db, 'member_subscriptions');
    let q = query(subsRef, orderBy('year', 'desc'));
    if (effectiveGroupId) {
      q = query(subsRef, where('group_id', '==', effectiveGroupId), orderBy('year', 'desc'));
    }
    const snap = await getDocs(q);
    return snap.docs.map(toSubscription);
  },

  async listPayments(params?: { groupId?: string }): Promise<PaymentRecord[]> {
    const effectiveGroupId =
      activeActor?.role === 'رئيس المجموعة' ? activeActor.groupId : params?.groupId;
    enforceServiceAuth('payment:read', params?.groupId ?? effectiveGroupId);
    const paymentsRef = collection(db, 'payments');
    let q = query(paymentsRef, orderBy('date', 'desc'));
    if (effectiveGroupId) {
      q = query(paymentsRef, where('group_id', '==', effectiveGroupId), orderBy('date', 'desc'));
    }
    const snap = await getDocs(q);
    return snap.docs.map(toPayment);
  },

  async listPaymentsPaginated(options: {
    pageSize?: number;
    startAfterDoc?: DocumentSnapshot;
    filters?: {
      search?: string;
      yearFilter?: string;
      groupFilter?: string;
      statusFilter?: string;
    };
  } = {}): Promise<{ payments: PaymentRecord[]; lastDoc: DocumentSnapshot | null; hasMore: boolean }> {
    enforceServiceAuth('payment:read');
    const { pageSize = 25, startAfterDoc } = options;

    const constraints: any[] = [];
    if (activeActor?.role === 'رئيس المجموعة' && activeActor.groupId) {
      constraints.push(where('group_id', '==', activeActor.groupId));
    }
    constraints.push(orderBy('date', 'desc'));

    if (startAfterDoc) {
      constraints.push(startAfter(startAfterDoc));
    }
    constraints.push(limit(pageSize + 1));

    const q = query(collection(db, 'payments'), ...constraints);
    const snap = await getDocs(q);

    const docs = snap.docs;
    const hasMore = docs.length > pageSize;
    const payments = docs.slice(0, pageSize).map(toPayment);
    const lastDoc = hasMore ? docs[pageSize - 1] : docs[docs.length - 1] || null;

    return { payments, lastDoc, hasMore };
  },

  async listQittat(params?: { groupId?: string }): Promise<Qitta[]> {
    enforceServiceAuth('qitta:read', params?.groupId);
    const qittatRef = collection(db, 'qittat');
    const q = query(qittatRef, orderBy('created_at', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.map(toQitta);
  },

  async listMarriageAids(params?: { groupId?: string }): Promise<MarriageAid[]> {
    enforceServiceAuth('marriage_aid:read', params?.groupId);
    const aidsRef = collection(db, 'marriage_aids');
    let q = query(aidsRef, orderBy('due_date', 'desc'));
    if (params?.groupId) {
      q = query(aidsRef, where('group_id', '==', params.groupId), orderBy('due_date', 'desc'));
    }
    const snap = await getDocs(q);
    return snap.docs.map(toMarriageAid);
  },

  async listExpenses(params?: { groupId?: string }): Promise<Expense[]> {
    enforceServiceAuth('expense:read', params?.groupId);
    const expensesRef = collection(db, 'expenses');
    const q = query(expensesRef, orderBy('date', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.map(toExpense);
  },

  async getSettings(): Promise<FundSettings> {
    const settingsRef = doc(db, 'fund_settings', 'default');
    const snap = await getDoc(settingsRef);
    if (snap.exists()) return toSettings(snap);
    return {
      fundName: 'صندوق الإشراف',
      subName: 'ذوي محسن',
      currency: 'ر.س',
      city: 'الرياض',
      notifyOnPayment: true,
      notifyOnOverdue: true,
      notifyOnMarriageAid: true,
      monthlyReminderDay: 25,
      compactTables: false,
    };
  },

  async updateFundSettings(settings: FundSettings): Promise<void> {
    enforceServiceAuth('settings:manage');
    const settingsRef = doc(db, 'fund_settings', 'default');
    await setDoc(settingsRef, {
      fund_name: settings.fundName,
      sub_name: settings.subName,
      currency: settings.currency,
      city: settings.city,
      notify_on_payment: settings.notifyOnPayment,
      notify_on_overdue: settings.notifyOnOverdue,
      notify_on_marriage_aid: settings.notifyOnMarriageAid,
      monthly_reminder_day: settings.monthlyReminderDay,
      compact_tables: settings.compactTables,
      updated_at: serverTimestamp(),
    }, { merge: true });
    if (activeActor) {
      this.logAuditAction({
        action: 'settings_updated',
        performedByUid: activeActor.id,
        performedByName: activeActor.name,
        performedByRole: activeActor.role,
        targetEntityType: 'fund_settings',
        targetEntityId: 'default',
        details: { fundName: settings.fundName, city: settings.city },
      }).catch(() => {});
    }
  },

  async logAuditAction(entry: Omit<AuditLog, 'id' | 'timestamp'>): Promise<void> {
    const id = crypto.randomUUID();
    await setDoc(doc(db, 'audit_logs', id), {
      action: entry.action,
      performedByUid: entry.performedByUid,
      performedByName: entry.performedByName,
      performedByRole: entry.performedByRole,
      targetUserId: entry.targetUserId ?? null,
      targetEntityType: entry.targetEntityType ?? null,
      targetEntityId: entry.targetEntityId ?? null,
      details: entry.details ?? {},
      timestamp: serverTimestamp(),
    });
  },

  async listUsers(): Promise<SystemUser[]> {
    enforceServiceAuth('user:manage');
    const usersRef = collection(db, 'system_users');
    const q = query(usersRef, orderBy('created_at', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.map(toSystemUser);
  },

  async listSystemUsers(): Promise<SystemUser[]> {
    return this.listUsers();
  },

  async getUserByUsername(username: string): Promise<SystemUser | null> {
    const usersRef = collection(db, 'system_users');
    const q = query(usersRef, where('username', '==', username.trim().toLowerCase()), orderBy('created_at', 'desc'), limit(1));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return toSystemUser(snap.docs[0]);
  },

  async getUserById(userId: string): Promise<SystemUser | null> {
    enforceServiceAuth('user:manage');
    const snap = await getDoc(doc(db, 'system_users', userId));
    if (!snap.exists()) return null;
    return toSystemUser(snap);
  },

  async createUser(data: Omit<SystemUser, 'id' | 'createdAt'> & { password?: string }): Promise<SystemUser> {
    enforceServiceAuth('user:manage');

    const now = new Date().toISOString().split('T')[0];
    const cleanName = data.name.trim();
    const cleanUsername = data.username.trim().toLowerCase();
    const cleanPassword = data.password?.trim() ?? '';

    if (!cleanName || !cleanUsername) {
      throw new Error('يرجى إدخال الاسم واسم المستخدم.');
    }
    if (!/^[a-z0-9._-]+$/.test(cleanUsername)) {
      throw new Error('اسم المستخدم يجب أن يحتوي على أحرف إنجليزية وأرقام فقط (بدون مسافات).');
    }
    if (cleanPassword.length < 8) {
      throw new Error('كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
    }

    const existingUser = await this.getUserByUsername(cleanUsername);
    if (existingUser) {
      throw new Error('DUPLICATE_USERNAME');
    }

    if (data.role === 'رئيس المجموعة' && !data.groupId) {
      throw new Error('يرجى تحديد المجموعة التابعة لرئيس المجموعة.');
    }

    let linkedMemberId = data.linkedMemberId?.trim() || undefined;
    let linkedMemberName = data.linkedMemberName?.trim() || undefined;
    if (data.role === 'مسؤول القطات') {
      if (!linkedMemberId) {
        throw new Error('يجب ربط حساب مسؤول القطات بعضو مسجل ونشط في الصندوق.');
      }
      const memberSnap = await getDoc(doc(db, 'members', linkedMemberId));
      if (!memberSnap.exists()) {
        throw new Error('العضو المرتبط غير موجود في سجلات الصندوق.');
      }
      const memberData = memberSnap.data();
      if (memberData.member_status !== 'نشط') {
        throw new Error('لا يمكن ربط مسؤول القطات بعضو موقوف.');
      }
      linkedMemberName = memberData.name || linkedMemberName || '';

      // Enforce single active Qitta Manager rule: deactivate any previously active Qitta manager
      const activeQittaQuery = query(
        collection(db, 'system_users'),
        where('role', '==', 'مسؤول القطات'),
        where('status', '==', 'نشط')
      );
      const activeQittaSnap = await getDocs(activeQittaQuery);
      for (const prevDoc of activeQittaSnap.docs) {
        await updateDoc(prevDoc.ref, {
          status: 'معطل',
          sessions_revoked_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
      }
    } else {
      linkedMemberId = undefined;
      linkedMemberName = undefined;
    }

    const sanitizedPermissions = sanitizePermissionsForRole(data.role, data.permissions ?? []);
    const passwordHash = await hashPassword(cleanPassword);

    const baseEmail = `${cleanUsername}@supervision-fund.local`;
    let usedEmail = baseEmail;
    let firebaseUid: string;

    // IMPORTANT: Use secondary Firebase Auth instance so Admin's active session is never overwritten
    const secondaryAuth = getSecondaryAuth();
    try {
      try {
        const userCredential = await createUserWithEmailAndPassword(secondaryAuth, usedEmail, cleanPassword);
        firebaseUid = userCredential.user.uid;
      } catch (authError: any) {
        if (authError.code === 'auth/operation-not-allowed' || authError.code === 'auth/configuration-not-found') {
          throw new Error('يرجى تفعيل مزود Email/Password في Firebase Console أولاً لإنشاء مستخدمين بكلمة مرور.');
        }
        if (authError.code === 'auth/email-already-in-use') {
          try {
            const cred = await signInWithEmailAndPassword(secondaryAuth, usedEmail, cleanPassword);
            firebaseUid = cred.user.uid;
          } catch {
            usedEmail = `${cleanUsername}+${Date.now()}@supervision-fund.local`;
            const cred = await createUserWithEmailAndPassword(secondaryAuth, usedEmail, cleanPassword);
            firebaseUid = cred.user.uid;
          }
        } else {
          throw authError;
        }
      }

      const userData: Record<string, any> = {
        name: cleanName,
        username: cleanUsername,
        role: data.role,
        group_id: data.role === 'مدير الصندوق' ? null : (data.groupId ?? null),
        group_name: data.role === 'مدير الصندوق' ? 'جميع المجموعات' : (data.groupName ?? ''),
        linked_member_id: linkedMemberId ?? null,
        linked_member_name: linkedMemberName ?? null,
        permissions: sanitizedPermissions,
        status: data.status ?? 'نشط',
        password_hash: passwordHash,
        must_change_password: false,
        sessions_revoked_at: null,
        created_at: serverTimestamp(),
      };
      if (usedEmail !== baseEmail) {
        userData.firebase_auth_email = usedEmail;
      }

      await setDoc(doc(db, 'system_users', firebaseUid), userData);

      const user: SystemUser = {
        id: firebaseUid,
        name: cleanName,
        username: cleanUsername,
        role: data.role,
        groupId: data.role === 'مدير الصندوق' ? undefined : data.groupId,
        groupName: data.role === 'مدير الصندوق' ? 'جميع المجموعات' : (data.groupName ?? ''),
        linkedMemberId,
        linkedMemberName,
        permissions: sanitizedPermissions,
        status: data.status ?? 'نشط',
        createdAt: now,
      };

      if (activeActor) {
        this.logAuditAction({
          action: 'user_created',
          performedByUid: activeActor.id,
          performedByName: activeActor.name,
          performedByRole: activeActor.role,
          targetUserId: firebaseUid,
          targetEntityType: 'system_user',
          targetEntityId: firebaseUid,
          details: {
            username: cleanUsername,
            role: data.role,
            groupId: data.groupId ?? null,
            linkedMemberId: linkedMemberId ?? null,
          },
        }).catch(() => {});
      }

      return user;
    } finally {
      await signOut(secondaryAuth).catch(() => {});
    }
  },

  async updateUser(id: string, data: Partial<SystemUser> & { password?: string }): Promise<void> {
    enforceServiceAuth('user:manage');

    const userRef = doc(db, 'system_users', id);
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      throw new Error('المستخدم غير موجود.');
    }

    const existing = userSnap.data();

    if (existing.role === 'مدير الصندوق') {
      if (data.role !== undefined && data.role !== 'مدير الصندوق') {
        throw new Error('FUND_MANAGER_ROLE_IMMUTABLE');
      }
      if (data.status !== undefined && data.status !== 'نشط') {
        throw new Error('FUND_MANAGER_CANNOT_DISABLE');
      }
      if (data.permissions !== undefined) {
        const criticalPerms: PageId[] = ['dashboard', 'members', 'groups', 'subscriptions', 'payments', 'overdue', 'qittat', 'marriage-aid', 'expenses', 'reports', 'users', 'settings'];
        const missingCritical = criticalPerms.filter(p => !data.permissions!.includes(p));
        if (missingCritical.length > 0) {
          throw new Error('FUND_MANAGER_CRITICAL_PERMISSIONS_REQUIRED');
        }
      }
    }

    const nextRole = data.role ?? existing.role;
    const nextStatus = data.status ?? existing.status;

    if (data.username !== undefined) {
      const cleanUsername = data.username.trim().toLowerCase();
      if (!cleanUsername || !/^[a-z0-9._-]+$/.test(cleanUsername)) {
        throw new Error('اسم المستخدم يجب أن يحتوي على أحرف إنجليزية وأرقام فقط.');
      }
      const existingByUsername = await this.getUserByUsername(cleanUsername);
      if (existingByUsername && existingByUsername.id !== id) {
        throw new Error('DUPLICATE_USERNAME');
      }
    }

    const nextGroupId = data.groupId !== undefined ? (data.groupId || null) : (existing.group_id || null);
    if (nextRole === 'رئيس المجموعة' && !nextGroupId) {
      throw new Error('يرجى تحديد المجموعة التابعة لرئيس المجموعة.');
    }

    let nextLinkedMemberId: string | null =
      data.linkedMemberId !== undefined ? (data.linkedMemberId || null) : (existing.linked_member_id || null);
    let nextLinkedMemberName: string | null =
      data.linkedMemberName !== undefined ? (data.linkedMemberName || null) : (existing.linked_member_name || null);

    if (nextRole === 'مسؤول القطات') {
      if (!nextLinkedMemberId) {
        throw new Error('يجب ربط حساب مسؤول القطات بعضو مسجل ونشط في الصندوق.');
      }
      const memberSnap = await getDoc(doc(db, 'members', nextLinkedMemberId));
      if (!memberSnap.exists()) {
        throw new Error('العضو المرتبط غير موجود في سجلات الصندوق.');
      }
      const memberData = memberSnap.data();
      if (memberData.member_status !== 'نشط') {
        throw new Error('لا يمكن ربط مسؤول القطات بعضو موقوف.');
      }
      nextLinkedMemberName = memberData.name || nextLinkedMemberName || '';

      if (nextStatus === 'نشط') {
        const activeQittaQuery = query(
          collection(db, 'system_users'),
          where('role', '==', 'مسؤول القطات'),
          where('status', '==', 'نشط')
        );
        const activeQittaSnap = await getDocs(activeQittaQuery);
        for (const prevDoc of activeQittaSnap.docs) {
          if (prevDoc.id !== id) {
            await updateDoc(prevDoc.ref, {
              status: 'معطل',
              sessions_revoked_at: serverTimestamp(),
              updated_at: serverTimestamp(),
            });
          }
        }
      }
    } else {
      nextLinkedMemberId = null;
      nextLinkedMemberName = null;
    }

    const updateData: Record<string, any> = { updated_at: serverTimestamp() };
    if (data.name !== undefined) updateData.name = data.name.trim();
    if (data.username !== undefined) updateData.username = data.username.trim().toLowerCase();
    if (data.role !== undefined) updateData.role = data.role;
    if (nextRole === 'مدير الصندوق') {
      updateData.group_id = null;
      updateData.group_name = 'جميع المجموعات';
    } else {
      if (data.groupId !== undefined) updateData.group_id = data.groupId ?? null;
      if (data.groupName !== undefined) updateData.group_name = data.groupName;
    }
    updateData.linked_member_id = nextLinkedMemberId;
    updateData.linked_member_name = nextLinkedMemberName;

    const rawPerms = (data.permissions ?? existing.permissions ?? []) as PageId[];
    updateData.permissions = sanitizePermissionsForRole(nextRole, rawPerms);

    if (data.status !== undefined) updateData.status = data.status;

    const roleChanged = data.role !== undefined && data.role !== existing.role;
    const groupChanged = data.groupId !== undefined && (data.groupId || null) !== (existing.group_id || null);
    if (data.status === 'معطل' || roleChanged || groupChanged) {
      updateData.sessions_revoked_at = serverTimestamp();
    } else if (data.status === 'نشط' && existing.status === 'معطل') {
      updateData.sessions_revoked_at = null;
    }

    await updateDoc(userRef, updateData);

    if (activeActor) {
      this.logAuditAction({
        action: data.status === 'معطل' ? 'user_disabled' : data.status === 'نشط' && existing.status === 'معطل' ? 'user_enabled' : 'user_updated',
        performedByUid: activeActor.id,
        performedByName: activeActor.name,
        performedByRole: activeActor.role,
        targetUserId: id,
        targetEntityType: 'system_user',
        targetEntityId: id,
        details: {
          role: nextRole,
          status: nextStatus,
          groupId: nextGroupId,
          linkedMemberId: nextLinkedMemberId,
        },
      }).catch(() => {});
    }
  },

  async createMember(data: Omit<Member, 'id' | 'serial'>): Promise<Member> {
    enforceServiceAuth('member:write', data.groupId);
    const cleanName = String(data.name ?? '').trim();
    const cleanNationalId = String(data.nationalId ?? '').trim();
    const cleanBirthDate = String(data.birthDate ?? '').trim();
    const cleanGroupId = String(data.groupId ?? '').trim();

    if (!cleanName) throw new Error('INVALID_MEMBER_NAME');
    if (!cleanNationalId) throw new Error('INVALID_NATIONAL_ID');
    if (!cleanBirthDate || cleanBirthDate > getTodayIsoDate()) {
      throw new Error('INVALID_BIRTH_DATE');
    }
    if (!cleanGroupId) throw new Error('GROUP_NOT_FOUND');

    const createdMember = await runTransaction(db, async (transaction) => {
      // Read phase first
      const counterRef = doc(db, 'counters', 'members_serial');
      const counterSnap = await transaction.get(counterRef);
      const nextSerial = (counterSnap.exists() ? counterSnap.data().value : 0) + 1;

      const existingQuery = query(
        collection(db, 'members'),
        where('national_id', '==', cleanNationalId),
        limit(1)
      );
      const existingSnap = await getDocs(existingQuery);
      if (!existingSnap.empty) {
        throw new Error('DUPLICATE_NATIONAL_ID');
      }

      const groupRef = doc(db, 'groups', cleanGroupId);
      const groupSnap = await transaction.get(groupRef);
      if (!groupSnap.exists() || groupSnap.data().status === 'معطلة') {
        throw new Error('GROUP_NOT_FOUND');
      }
      if (groupSnap.data().status === 'مؤرشفة') {
        throw new Error('GROUP_ARCHIVED');
      }
      const groupName = groupSnap.data().name ?? '';

      const id = crypto.randomUUID();
      const now = serverTimestamp();
      const nowIso = new Date().toISOString();
      const joinDate = data.joinDate || getTodayIsoDate();

      const member: Member = {
        id,
        serial: nextSerial,
        name: cleanName,
        nationalId: cleanNationalId,
        birthDate: cleanBirthDate,
        groupId: cleanGroupId,
        groupName,
        joinDate,
        createdAt: nowIso,
        memberStatus: data.memberStatus ?? 'نشط',
        subscriptionStatus: data.subscriptionStatus ?? 'متأخر',
      };

      transaction.set(doc(db, 'members', id), {
        serial: member.serial,
        name: member.name,
        national_id: member.nationalId,
        birth_date: member.birthDate,
        group_id: member.groupId,
        group_name: member.groupName,
        join_date: member.joinDate,
        member_status: member.memberStatus,
        subscription_status: member.subscriptionStatus,
        created_at: now,
      });

      transaction.set(counterRef, { value: nextSerial }, { merge: true });

      transaction.set(doc(db, 'member_directory', id), {
        name: member.name,
        group_id: member.groupId,
        group_name: member.groupName,
        member_status: member.memberStatus,
        is_eligible: isEligibleForFund(member.birthDate),
        updated_at: now,
      });

      return member;
    });

    if (activeActor) {
      this.logAuditAction({
        action: 'member_created',
        performedByUid: activeActor.id,
        performedByName: activeActor.name,
        performedByRole: activeActor.role,
        targetEntityType: 'members',
        targetEntityId: createdMember.id,
        details: {
          name: createdMember.name,
          nationalId: createdMember.nationalId,
          groupId: createdMember.groupId,
          groupName: createdMember.groupName,
        },
      }).catch(() => {});
    }

    return createdMember;
  },

  async updateMember(id: string, data: Partial<Member>): Promise<void> {
    enforceServiceAuth('member:write', data.groupId);
    let updatedNameForGroupSync: string | null = null;

    await runTransaction(db, async (transaction) => {
      const memberRef = doc(db, 'members', id);
      const memberSnap = await transaction.get(memberRef);
      if (!memberSnap.exists()) {
        throw new Error('MEMBER_NOT_FOUND');
      }

      const updateData: any = { updated_at: serverTimestamp() };
      const currentData = memberSnap.data();

      if (data.name !== undefined) {
        const cleanName = String(data.name).trim();
        if (!cleanName) throw new Error('INVALID_MEMBER_NAME');
        updateData.name = cleanName;
        if (cleanName !== currentData.name) {
          updatedNameForGroupSync = cleanName;
        }
      }
      if (data.nationalId !== undefined) {
        const cleanNationalId = String(data.nationalId).trim();
        if (!cleanNationalId) throw new Error('INVALID_NATIONAL_ID');
        const existingQuery = query(
          collection(db, 'members'),
          where('national_id', '==', cleanNationalId),
          limit(1)
        );
        const existingSnap = await getDocs(existingQuery);
        if (!existingSnap.empty && existingSnap.docs[0].id !== id) {
          throw new Error('DUPLICATE_NATIONAL_ID');
        }
        updateData.national_id = cleanNationalId;
      }
      if (data.birthDate !== undefined) {
        const cleanBirthDate = String(data.birthDate).trim();
        if (!cleanBirthDate || cleanBirthDate > getTodayIsoDate()) {
          throw new Error('INVALID_BIRTH_DATE');
        }
        updateData.birth_date = cleanBirthDate;
      }
      if (data.groupId !== undefined) {
        const groupRef = doc(db, 'groups', data.groupId);
        const groupSnap = await transaction.get(groupRef);
        if (!groupSnap.exists() || groupSnap.data().status === 'معطلة') {
          throw new Error('GROUP_NOT_FOUND');
        }
        if (data.groupId !== currentData.group_id && groupSnap.data().status === 'مؤرشفة') {
          throw new Error('GROUP_ARCHIVED');
        }
        updateData.group_id = data.groupId;
        updateData.group_name = groupSnap.data().name ?? '';
      }
      if (data.memberStatus !== undefined) updateData.member_status = data.memberStatus;
      if (data.subscriptionStatus !== undefined) updateData.subscription_status = data.subscriptionStatus;

      transaction.update(memberRef, updateData);

      const updatedData = { ...currentData, ...updateData };
      transaction.set(doc(db, 'member_directory', id), {
        name: updatedData.name,
        group_id: updatedData.group_id,
        group_name: updatedData.group_name,
        member_status: updatedData.member_status,
        is_eligible: isEligibleForFund(updatedData.birth_date || ''),
        updated_at: serverTimestamp(),
      }, { merge: true });
    });

    if (updatedNameForGroupSync) {
      const ledGroupsSnap = await getDocs(query(collection(db, 'groups'), where('leader_id', '==', id)));
      if (!ledGroupsSnap.empty) {
        const batch = writeBatch(db);
        ledGroupsSnap.docs.forEach((gDoc) => {
          batch.update(gDoc.ref, { leader_name: updatedNameForGroupSync, updated_at: serverTimestamp() });
        });
        await batch.commit();
      }
    }

    if (activeActor) {
      this.logAuditAction({
        action: 'member_updated',
        performedByUid: activeActor.id,
        performedByName: activeActor.name,
        performedByRole: activeActor.role,
        targetEntityType: 'members',
        targetEntityId: id,
        details: {
          name: data.name,
          groupId: data.groupId,
          memberStatus: data.memberStatus,
        },
      }).catch(() => {});
    }
  },

  async toggleArchiveMember(id: string): Promise<'نشط' | 'موقوف'> {
    enforceServiceAuth('member:write');
    let nextStatusResult: 'نشط' | 'موقوف' = 'موقوف';
    let memberName = '';
    await runTransaction(db, async (transaction) => {
      const memberRef = doc(db, 'members', id);
      const memberSnap = await transaction.get(memberRef);
      if (!memberSnap.exists()) {
        throw new Error('MEMBER_NOT_FOUND');
      }
      const current = memberSnap.data().member_status;
      memberName = memberSnap.data().name ?? '';
      const nextStatus: 'نشط' | 'موقوف' = current === 'نشط' ? 'موقوف' : 'نشط';
      nextStatusResult = nextStatus;
      transaction.update(memberRef, { member_status: nextStatus, updated_at: serverTimestamp() });

      transaction.set(doc(db, 'member_directory', id), {
        member_status: nextStatus,
        updated_at: serverTimestamp(),
      }, { merge: true });
    });

    if (activeActor) {
      this.logAuditAction({
        action: nextStatusResult === 'موقوف' ? 'member_archived' : 'member_restored',
        performedByUid: activeActor.id,
        performedByName: activeActor.name,
        performedByRole: activeActor.role,
        targetEntityType: 'members',
        targetEntityId: id,
        details: { name: memberName, nextStatus: nextStatusResult },
      }).catch(() => {});
    }
    return nextStatusResult;
  },

  async deleteMemberIfUnlinked(id: string): Promise<void> {
    enforceServiceAuth('member:write');
    const memberRef = doc(db, 'members', id);
    const memberSnap = await getDoc(memberRef);
    if (!memberSnap.exists()) {
      throw new Error('MEMBER_NOT_FOUND');
    }

    const memberName = memberSnap.data().name ?? '';

    const [paymentsSnap, duesSnap, aidsSnap, leaderGroupsSnap, subsSnap, qittatSnap] = await Promise.all([
      getDocs(query(collection(db, 'payments'), where('member_id', '==', id), limit(1))),
      getDocs(query(collection(db, 'dues'), where('member_id', '==', id), limit(1))),
      getDocs(query(collection(db, 'marriage_aids'), where('member_id', '==', id), limit(1))),
      getDocs(query(collection(db, 'groups'), where('leader_id', '==', id), limit(1))),
      getDocs(query(collection(db, 'member_subscriptions'), where('member_id', '==', id))),
      getDocs(collection(db, 'qittat')),
    ]);

    if (!paymentsSnap.empty || !duesSnap.empty || !aidsSnap.empty || !leaderGroupsSnap.empty) {
      throw new Error('MEMBER_HAS_RECORDS');
    }

    const hasQittaParticipation = qittatSnap.docs.some((qDoc) => {
      const participants = qDoc.data().participants;
      return Array.isArray(participants) && participants.some((p: any) => p.member_id === id);
    });
    if (hasQittaParticipation) {
      throw new Error('MEMBER_HAS_RECORDS');
    }

    const hasPaidSubscriptionHistory = subsSnap.docs.some((sDoc) => {
      const sData = sDoc.data();
      if ((sData.founding_paid_halalas ?? 0) > 0) return true;
      if (Array.isArray(sData.month_paid_halalas) && sData.month_paid_halalas.some((v: number) => v > 0)) {
        return true;
      }
      if (Array.isArray(sData.months) && sData.months.some((st: string) => st === 'paid' || st === 'partial')) {
        return true;
      }
      return false;
    });
    if (hasPaidSubscriptionHistory) {
      throw new Error('MEMBER_HAS_RECORDS');
    }

    const batch = writeBatch(db);
    batch.delete(memberRef);
    batch.delete(doc(db, 'member_directory', id));
    subsSnap.docs.forEach((sDoc) => batch.delete(sDoc.ref));
    await batch.commit();

    if (activeActor) {
      this.logAuditAction({
        action: 'member_deleted',
        performedByUid: activeActor.id,
        performedByName: activeActor.name,
        performedByRole: activeActor.role,
        targetEntityType: 'members',
        targetEntityId: id,
        details: { name: memberName },
      }).catch(() => {});
    }
  },

  async createGroup(data: Omit<Group, 'id'>): Promise<Group> {
    enforceServiceAuth('group:write');
    const id = crypto.randomUUID();
    const group: Group = { ...data, id };
    await setDoc(doc(db, 'groups', id), {
      name: group.name,
      leader_id: group.leaderId,
      leader_user_id: group.leaderUserId ?? null,
      leader_name: group.leaderName,
      description: group.description,
      created_at: serverTimestamp(),
    });
    return group;
  },

  async updateGroup(id: string, data: Partial<Group>): Promise<void> {
    enforceServiceAuth('group:write');
    await updateDoc(doc(db, 'groups', id), data as any);
  },

  async createYearConfig(cfg: YearConfig): Promise<void> {
    enforceServiceAuth('subscription:write');
    await setDoc(doc(db, 'year_configs', String(cfg.year)), {
      year: cfg.year,
      founding_fee: Math.round(cfg.foundingFee * 100),
      monthly_fee: Math.round(cfg.monthlyFee * 100),
      months_count: cfg.monthsCount,
    });
  },

  async updateYearConfig(cfg: YearConfig): Promise<void> {
    enforceServiceAuth('subscription:write');
    await updateDoc(doc(db, 'year_configs', String(cfg.year)), {
      founding_fee: Math.round(cfg.foundingFee * 100),
      monthly_fee: Math.round(cfg.monthlyFee * 100),
      months_count: cfg.monthsCount,
    });
  },

  async createPayment(payment: Omit<PaymentRecord, 'id'>): Promise<PaymentRecord> {
    enforceServiceAuth('payment:write');
    const id = crypto.randomUUID();
    const rec: PaymentRecord = { ...payment, id };
    const idempotencyKey = `payment_${rec.memberId}_${rec.year}_${rec.date}_${rec.amount}_${Date.now()}`;
    await setDoc(doc(db, 'payments', id), {
      member_id: rec.memberId,
      member_name: rec.memberName,
      national_id: rec.nationalId,
      group_id: rec.groupId,
      group_name: rec.groupName,
      year: rec.year,
      months_label: rec.monthsLabel,
      allocated_to_founding_halalas: Math.round((rec.allocatedToFounding ?? 0) * 100),
      allocated_month_indices: rec.allocatedMonthIndices,
      due_halalas_snapshot: Math.round(rec.dueAmount * 100),
      amount_halalas: Math.round(rec.amount * 100),
      remaining_halalas_snapshot: Math.round(rec.remainingAmount * 100),
      payment_method: rec.paymentMethod,
      date: rec.date,
      status: rec.status,
      notes: rec.notes,
      idempotency_key: idempotencyKey,
      created_at: serverTimestamp(),
    });
    return rec;
  },

  async updatePayment(payment: PaymentRecord): Promise<void> {
    enforceServiceAuth('payment:write');
    await updateDoc(doc(db, 'payments', payment.id), {
      amount_halalas: Math.round(payment.amount * 100),
      status: payment.status,
      notes: payment.notes,
    });
  },

  async createQitta(data: Omit<Qitta, 'id'>): Promise<Qitta> {
    enforceServiceAuth('qitta:write');
    const id = crypto.randomUUID();
    const qitta: Qitta = { ...data, id };
    await setDoc(doc(db, 'qittat', id), {
      name: qitta.name,
      reason: qitta.reason,
      description: qitta.description,
      total_amount_halalas: Math.round(qitta.totalAmount * 100),
      distribution_mode: qitta.distributionMode,
      status: qitta.status,
      created_at: serverTimestamp(),
      participants: qitta.participants.map(p => ({
        member_id: p.memberId,
        member_name: p.memberName,
        share_amount_halalas: Math.round(p.shareAmount * 100),
        paid_amount_halalas: Math.round(p.paidAmount * 100),
        status: p.status,
      })),
    });
    return qitta;
  },

  async updateQitta(id: string, data: Partial<Qitta>): Promise<void> {
    enforceServiceAuth('qitta:write');
    await updateDoc(doc(db, 'qittat', id), data as any);
  },

  async recordQittaPayment(qittaId: string, memberId: string, amount: number): Promise<void> {
    enforceServiceAuth('qitta:write');
    const qittaRef = doc(db, 'qittat', qittaId);
    const qittaSnap = await getDoc(qittaRef);
    if (!qittaSnap.exists()) return;

    const qittaData = qittaSnap.data() as any;
    const participants = qittaData.participants || [];
    const participantIdx = participants.findIndex((p: any) => p.member_id === memberId);
    if (participantIdx === -1) return;

    const participant = participants[participantIdx];
    const currentPaid = fromHalalas(participant.paid_amount_halalas ?? 0);
    const shareAmount = fromHalalas(participant.share_amount_halalas ?? 0);
    const newPaid = Math.min(shareAmount, currentPaid + amount);
    const newStatus = newPaid >= shareAmount ? 'سدد كامل المبلغ' : newPaid > 0 ? 'دفع جزئياً' : 'لم يدفع';

    participants[participantIdx] = {
      ...participant,
      paid_amount_halalas: Math.round(newPaid * 100),
      status: newStatus,
    };

    const allPaid = participants.every((p: any) =>
      fromHalalas(p.paid_amount_halalas ?? 0) >= fromHalalas(p.share_amount_halalas ?? 0)
    );

    await updateDoc(qittaRef, {
      participants,
      status: allPaid ? 'مكتملة' : qittaData.status,
    });
  },

  async createMarriageAid(data: Omit<MarriageAid, 'id'>): Promise<MarriageAid> {
    enforceServiceAuth('marriage_aid:write');
    const id = crypto.randomUUID();
    const aid: MarriageAid = { ...data, id };
    await setDoc(doc(db, 'marriage_aids', id), {
      member_id: aid.memberId,
      member_name: aid.memberName,
      national_id: aid.nationalId,
      birth_date: aid.birthDate,
      amount_halalas: Math.round(aid.amount * 100),
      due_date: aid.dueDate,
      disbursement_date: aid.disbursementDate,
      status: aid.status,
      notes: aid.notes,
      created_at: serverTimestamp(),
    });
    return aid;
  },

  async disburseMarriageAid(aidId: string, disbursementDate: string): Promise<void> {
    enforceServiceAuth('marriage_aid:write');
    await updateDoc(doc(db, 'marriage_aids', aidId), {
      status: 'تم الصرف',
      disbursement_date: disbursementDate,
    });
  },

  async reverseMarriageAidDisbursement(aidId: string): Promise<void> {
    enforceServiceAuth('marriage_aid:write');
    await updateDoc(doc(db, 'marriage_aids', aidId), {
      status: 'قيد الانتظار',
      disbursement_date: '',
    });
  },

  async getMarriageAidById(id: string): Promise<MarriageAid | null> {
    enforceServiceAuth('marriage_aid:read');
    const snap = await getDoc(doc(db, 'marriage_aids', id));
    if (!snap.exists()) return null;
    return toMarriageAid(snap);
  },

  async createExpense(data: {
    year: number;
    title: string;
    reason: string;
    category: string;
    amount: number;
    date: string;
    notes: string;
    recordedBy: string;
  }): Promise<Expense> {
    enforceServiceAuth('expense:write');
    const id = crypto.randomUUID();
    const expense: Expense = {
      id,
      operationNumber: `EXP-${data.year}-${String(Date.now()).slice(-6)}`,
      year: data.year,
      title: data.title,
      reason: data.reason,
      category: data.category as Expense['category'],
      amount: data.amount,
      balanceBefore: 0,
      balanceAfter: 0,
      date: data.date,
      recordedBy: data.recordedBy,
      notes: data.notes,
    };
    await setDoc(doc(db, 'expenses', id), {
      operation_number: expense.operationNumber,
      year: expense.year,
      title: expense.title,
      reason: expense.reason,
      category: expense.category,
      amount_halalas: Math.round(expense.amount * 100),
      balance_before_halalas: 0,
      balance_after_halalas: 0,
      date: expense.date,
      recorded_by: expense.recordedBy,
      notes: expense.notes,
      created_at: serverTimestamp(),
    });
    return expense;
  },

  async updateExpense(id: string, data: Partial<Expense>): Promise<void> {
    enforceServiceAuth('expense:write');
    await updateDoc(doc(db, 'expenses', id), data as any);
  },

  async reverseExpense(id: string): Promise<void> {
    enforceServiceAuth('expense:write');
    const snap = await getDoc(doc(db, 'expenses', id));
    if (!snap.exists()) return;
    const data = snap.data() as any;
    await this.createExpense({
      year: data.year,
      title: `إلغاء مصروف - ${data.title}`,
      reason: `عكس المصروف رقم ${id}`,
      category: data.category,
      amount: fromHalalas(data.amount_halalas ?? 0),
      date: new Date().toISOString().split('T')[0],
      notes: `عكس معتمد للمصروف الأصلي`,
      recordedBy: data.recorded_by,
    });
  },

  // ==================== ATOMIC OPERATIONS (Expense + CashTransaction, MarriageAid + CashTransaction) ====================

  /**
   * Creates an expense and its corresponding cash transaction atomically in a single batch.
   * Prevents orphaned records if either write fails.
   */
  async createExpenseWithCashTransaction(
    expenseData: {
      year: number;
      title: string;
      reason: string;
      category: string;
      amount: number;
      date: string;
      notes: string;
      recordedBy: string;
    },
    cashTxData: Omit<CashTransaction, 'id' | 'createdAt' | 'sourceId'>
  ): Promise<{ expense: Expense; cashTransaction: CashTransaction }> {
    enforceServiceAuth('expense:write');
    const expenseId = crypto.randomUUID();
    const cashTxId = crypto.randomUUID();
    const now = serverTimestamp();

    const expense: Expense = {
      id: expenseId,
      operationNumber: `EXP-${expenseData.year}-${String(Date.now()).slice(-6)}`,
      year: expenseData.year,
      title: expenseData.title,
      reason: expenseData.reason,
      category: expenseData.category as Expense['category'],
      amount: expenseData.amount,
      balanceBefore: 0,
      balanceAfter: 0,
      date: expenseData.date,
      recordedBy: expenseData.recordedBy,
      notes: expenseData.notes,
      cashTransactionId: cashTxId,
    };

    const cashTx: CashTransaction = {
      ...cashTxData,
      id: cashTxId,
      sourceId: expenseId,
      createdAt: now,
    };

    const batch = writeBatch(db);
    batch.set(doc(db, 'expenses', expenseId), {
      operation_number: expense.operationNumber,
      year: expense.year,
      title: expense.title,
      reason: expense.reason,
      category: expense.category,
      amount_halalas: Math.round(expense.amount * 100),
      balance_before_halalas: 0,
      balance_after_halalas: 0,
      date: expense.date,
      recorded_by: expense.recordedBy,
      notes: expense.notes,
      cash_transaction_id: cashTxId,
      created_at: now,
    });
    batch.set(doc(db, 'cash_transactions', cashTxId), {
      direction: cashTx.direction,
      category: cashTx.category,
      amount_halalas: Math.round(cashTx.amount * 100),
      amountHalalas: Math.round(cashTx.amount * 100),
      date: cashTx.date,
      year: cashTx.year,
      member_id: cashTx.memberId ?? null,
      member_name: cashTx.memberName ?? null,
      group_id: cashTx.groupId ?? null,
      group_name: cashTx.groupName ?? null,
      source_type: cashTx.sourceType,
      source_id: cashTx.sourceId,
      description: cashTx.description ?? '',
      notes: cashTx.notes ?? '',
      recorded_by: cashTx.recordedBy ?? '',
      idempotency_key: cashTx.idempotencyKey,
      created_at: now,
    });
    await batch.commit();

    return { expense, cashTransaction: cashTx };
  },

  /**
   * Creates a marriage aid and optionally its cash transaction (if disbursed) atomically.
   */
  async createMarriageAidWithCashTransaction(
    aidData: Omit<MarriageAid, 'id'>,
    cashTxData?: Omit<CashTransaction, 'id' | 'createdAt' | 'sourceId'>
  ): Promise<{ marriageAid: MarriageAid; cashTransaction?: CashTransaction }> {
    enforceServiceAuth('marriage_aid:write');
    const aidId = crypto.randomUUID();
    const cashTxId = cashTxData ? crypto.randomUUID() : undefined;
    const now = serverTimestamp();

    const marriageAid: MarriageAid = {
      ...aidData,
      id: aidId,
      cashTransactionId: cashTxId,
    };

    const batch = writeBatch(db);
    batch.set(doc(db, 'marriage_aids', aidId), {
      member_id: marriageAid.memberId,
      member_name: marriageAid.memberName,
      national_id: marriageAid.nationalId,
      birth_date: marriageAid.birthDate,
      amount_halalas: Math.round(marriageAid.amount * 100),
      due_date: marriageAid.dueDate,
      disbursement_date: marriageAid.disbursementDate,
      status: marriageAid.status,
      notes: marriageAid.notes,
      cash_transaction_id: cashTxId ?? null,
      created_at: now,
    });

    let cashTransaction: CashTransaction | undefined;
    if (cashTxData && cashTxId) {
      cashTransaction = {
        ...cashTxData,
        id: cashTxId,
        sourceId: aidId,
        createdAt: now,
      };
      batch.set(doc(db, 'cash_transactions', cashTxId), {
        direction: cashTransaction.direction,
        category: cashTransaction.category,
        amount_halalas: Math.round(cashTransaction.amount * 100),
        amountHalalas: Math.round(cashTransaction.amount * 100),
        date: cashTransaction.date,
        year: cashTransaction.year,
        member_id: cashTransaction.memberId ?? null,
        member_name: cashTransaction.memberName ?? null,
        group_id: cashTransaction.groupId ?? null,
        group_name: cashTransaction.groupName ?? null,
        source_type: cashTransaction.sourceType,
        source_id: cashTransaction.sourceId,
        description: cashTransaction.description ?? '',
        notes: cashTransaction.notes ?? '',
        recorded_by: cashTransaction.recordedBy ?? '',
        idempotency_key: cashTransaction.idempotencyKey,
        created_at: now,
      });
    }

    await batch.commit();
    return { marriageAid, cashTransaction };
  },

  /**
   * Updates a marriage aid status to disbursed and creates the cash transaction atomically.
   */
  async disburseMarriageAidWithCashTransaction(
    aidId: string,
    disbursementDate: string,
    cashTxData: Omit<CashTransaction, 'id' | 'createdAt' | 'sourceId'>
  ): Promise<CashTransaction> {
    enforceServiceAuth('marriage_aid:write');
    const cashTxId = crypto.randomUUID();
    const now = serverTimestamp();

    const cashTransaction: CashTransaction = {
      ...cashTxData,
      id: cashTxId,
      sourceId: aidId,
      createdAt: now,
    };

    const batch = writeBatch(db);
    batch.update(doc(db, 'marriage_aids', aidId), {
      status: 'تم الصرف',
      disbursement_date: disbursementDate,
      cash_transaction_id: cashTxId,
    });
    batch.set(doc(db, 'cash_transactions', cashTxId), {
      direction: cashTransaction.direction,
      category: cashTransaction.category,
      amount_halalas: Math.round(cashTransaction.amount * 100),
      amountHalalas: Math.round(cashTransaction.amount * 100),
      date: cashTransaction.date,
      year: cashTransaction.year,
      member_id: cashTransaction.memberId ?? null,
      member_name: cashTransaction.memberName ?? null,
      group_id: cashTransaction.groupId ?? null,
      group_name: cashTransaction.groupName ?? null,
      source_type: cashTransaction.sourceType,
      source_id: cashTransaction.sourceId,
      description: cashTransaction.description ?? '',
      notes: cashTransaction.notes ?? '',
      recorded_by: cashTransaction.recordedBy ?? '',
      idempotency_key: cashTransaction.idempotencyKey,
      created_at: now,
    });
    await batch.commit();

    return cashTransaction;
  },

  async listFinancialTransactions(): Promise<any[]> {
    const ref = collection(db, 'financial_transactions');
    const q = query(ref, orderBy('created_at', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  async checkIdempotency(key: string): Promise<string | null> {
    if (!key) return null;
    const ref = collection(db, 'financial_transactions');
    const q = query(ref, where('idempotency_key', '==', key), limit(1));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs[0].id;
  },

  // Member Directory (for qitta managers to pick participants without full member data)
  async listMemberDirectory(): Promise<MemberDirectoryEntry[]> {
    if (activeActor && activeActor.role !== 'مدير الصندوق' && activeActor.role !== 'مسؤول القطات') {
      if (activeActor.role === 'رئيس المجموعة' && activeActor.groupId) {
        return this.listMemberDirectoryByGroup(activeActor.groupId);
      }
      throw new Error('ليس لديك صلاحية للوصول إلى دليل الأعضاء.');
    }
    if (!activeActor && !auth.currentUser) {
      throw new Error('غير مصرح: يجب تسجيل الدخول.');
    }
    const membersRef = collection(db, 'member_directory');
    const q = query(membersRef, orderBy('name'));
    const snap = await getDocs(q);
    return snap.docs.map(toMemberDirectory);
  },

  async listMemberDirectoryByGroup(groupId: string): Promise<MemberDirectoryEntry[]> {
    enforceServiceAuth('member:read', groupId);
    const membersRef = collection(db, 'member_directory');
    const q = query(membersRef, where('group_id', '==', groupId), where('member_status', '==', 'نشط'), orderBy('name'));
    const snap = await getDocs(q);
    return snap.docs.map(toMemberDirectory);
  },

  async createOrUpdateMemberDirectory(entry: MemberDirectoryEntry): Promise<void> {
    enforceServiceAuth('member:write');
    await setDoc(doc(db, 'member_directory', entry.id), {
      name: entry.name,
      group_id: entry.groupId,
      group_name: entry.groupName,
      member_status: entry.memberStatus,
      is_eligible: entry.isEligible !== undefined ? entry.isEligible : true,
      updated_at: serverTimestamp(),
    });
  },

  async deleteMemberDirectory(id: string): Promise<void> {
    enforceServiceAuth('member:write');
    await updateDoc(doc(db, 'member_directory', id), {
      member_status: 'موقوف',
      updated_at: serverTimestamp(),
    });
  },

  // ==================== DUES MANAGEMENT ====================

  /**
   * Creates dues for all active members for a given year based on year config.
   * This should be called explicitly by admin after reviewing the year config.
   */
  async createDuesForYear(year: number, yearConfig: YearConfig, members: Member[]): Promise<{ created: number; skipped: number }> {
    enforceServiceAuth('subscription:write');
    const batch = writeBatch(db);
    const duesRef = collection(db, 'dues');
    const now = new Date().toISOString();
    let created = 0;
    let skipped = 0;

    // Check existing dues for this year
    const existingDuesQuery = query(duesRef, where('year', '==', year));
    const existingSnap = await getDocs(existingDuesQuery);
    // Include year in key for explicit uniqueness (defensive: query already filters by year)
    const existingKeys = new Set(existingSnap.docs.map(d => `${d.data().year}_${d.data().member_id}_${d.data().type}_${d.data().month_key ?? 'founding'}`));

    for (const member of members) {
      if (member.memberStatus !== 'نشط') {
        skipped++;
        continue;
      }

      // Founding fee due (one per member per year)
      const foundingKey = `${year}_${member.id}_founding_founding`;
      if (!existingKeys.has(foundingKey) && yearConfig.foundingFee > 0) {
        const dueId = crypto.randomUUID();
        const due: Due = {
          id: dueId,
          memberId: member.id,
          memberName: member.name,
          nationalId: member.nationalId,
          groupId: member.groupId,
          groupName: member.groupName,
          year,
          type: 'founding',
          amountDue: yearConfig.foundingFee,
          amountPaid: 0,
          amountRemaining: yearConfig.foundingFee,
          amountDueHalalas: toHalalas(yearConfig.foundingFee),
          amountPaidHalalas: 0,
          amountRemainingHalalas: toHalalas(yearConfig.foundingFee),
          status: 'upcoming',
          createdAt: now,
          updatedAt: now,
        };
        batch.set(doc(duesRef, dueId), {
          member_id: due.memberId,
          member_name: due.memberName,
          national_id: due.nationalId,
          group_id: due.groupId,
          group_name: due.groupName,
          year: due.year,
          type: due.type,
          month_key: null,
          amount_due_halalas: due.amountDueHalalas,
          amount_paid_halalas: due.amountPaidHalalas,
          amount_remaining_halalas: due.amountRemainingHalalas,
          status: due.status,
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
        created++;
      }

      // Monthly dues for each month in the period
      for (let monthIdx = 0; monthIdx < yearConfig.monthsCount; monthIdx++) {
        const monthlyKey = `${year}_${member.id}_monthly_${monthIdx}`;
        if (!existingKeys.has(monthlyKey) && yearConfig.monthlyFee > 0) {
          const dueId = crypto.randomUUID();
          const due: Due = {
            id: dueId,
            memberId: member.id,
            memberName: member.name,
            nationalId: member.nationalId,
            groupId: member.groupId,
            groupName: member.groupName,
            year,
            type: 'monthly',
            monthKey: monthIdx,
            amountDue: yearConfig.monthlyFee,
            amountPaid: 0,
            amountRemaining: yearConfig.monthlyFee,
            amountDueHalalas: toHalalas(yearConfig.monthlyFee),
            amountPaidHalalas: 0,
            amountRemainingHalalas: toHalalas(yearConfig.monthlyFee),
            status: 'upcoming',
            createdAt: now,
            updatedAt: now,
          };
          batch.set(doc(duesRef, dueId), {
            member_id: due.memberId,
            member_name: due.memberName,
            national_id: due.nationalId,
            group_id: due.groupId,
            group_name: due.groupName,
            year: due.year,
            type: due.type,
            month_key: due.monthKey,
            amount_due_halalas: due.amountDueHalalas,
            amount_paid_halalas: due.amountPaidHalalas,
            amount_remaining_halalas: due.amountRemainingHalalas,
            status: due.status,
            created_at: serverTimestamp(),
            updated_at: serverTimestamp(),
          });
          created++;
        }
      }
    }

    if (created > 0) {
      await batch.commit();
    }
    return { created, skipped };
  },

  async updateDuesForYearConfig(year: number, yearConfig: YearConfig): Promise<{ updated: number }> {
    enforceServiceAuth('subscription:write');
    const duesRef = collection(db, 'dues');
    const q = query(duesRef, where('year', '==', year));
    const snap = await getDocs(q);
    
    if (snap.empty) return { updated: 0 };
    
    const batch = writeBatch(db);
    const now = new Date().toISOString();
    let updated = 0;
    
    for (const docSnap of snap.docs) {
      const dueData = docSnap.data();
      const dueId = docSnap.id;
      
      let newAmountDue = 0;
      if (dueData.type === 'founding') {
        newAmountDue = yearConfig.foundingFee;
      } else if (dueData.type === 'monthly') {
        newAmountDue = yearConfig.monthlyFee;
      }
      
      const newAmountDueHalalas = toHalalas(newAmountDue);
      const amountPaidHalalas = dueData.amount_paid_halalas ?? 0;
      const newAmountRemainingHalalas = Math.max(0, newAmountDueHalalas - amountPaidHalalas);
      
      let newStatus: Due['status'] = 'upcoming';
      if (newAmountRemainingHalalas <= 0) {
        newStatus = 'paid';
      } else if (amountPaidHalalas > 0) {
        newStatus = 'partial';
      } else if (!isFutureScheduledYear(year)) {
        newStatus = 'overdue';
      }
      
      batch.update(docSnap.ref, {
        amount_due_halalas: newAmountDueHalalas,
        amount_remaining_halalas: newAmountRemainingHalalas,
        status: newStatus,
        updated_at: serverTimestamp(),
      });
      updated++;
    }
    
    if (updated > 0) {
      await batch.commit();
    }
    return { updated };
  },

  async listDues(params?: { year?: number; memberId?: string; groupId?: string; type?: DueType; status?: string }): Promise<Due[]> {
    const effectiveGroupId =
      activeActor?.role === 'رئيس المجموعة' ? activeActor.groupId : params?.groupId;
    enforceServiceAuth('overdue:read', params?.groupId ?? effectiveGroupId);

    const duesRef = collection(db, 'dues');
    let q = query(duesRef, orderBy('created_at', 'desc'));

    if (effectiveGroupId) {
      q = query(duesRef, where('group_id', '==', effectiveGroupId), orderBy('created_at', 'desc'));
    } else if (params?.year) {
      q = query(duesRef, where('year', '==', params.year), orderBy('created_at', 'desc'));
    } else if (params?.memberId) {
      q = query(duesRef, where('member_id', '==', params.memberId), orderBy('created_at', 'desc'));
    } else if (params?.type) {
      q = query(duesRef, where('type', '==', params.type), orderBy('created_at', 'desc'));
    } else if (params?.status) {
      q = query(duesRef, where('status', '==', params.status), orderBy('created_at', 'desc'));
    }

    const snap = await getDocs(q);
    let dues = snap.docs.map(toDue);

    // Apply multiple filters in memory if needed
    if (params?.year) {
      dues = dues.filter(d => d.year === params.year);
    }
    if (params?.memberId) {
      dues = dues.filter(d => d.memberId === params.memberId);
    }
    if (effectiveGroupId) {
      dues = dues.filter(d => d.groupId === effectiveGroupId);
    }
    if (params?.type) {
      dues = dues.filter(d => d.type === params.type);
    }
    if (params?.status) {
      dues = dues.filter(d => d.status === params.status);
    }

    return dues;
  },

  async getDuesForMemberYear(memberId: string, year: number): Promise<Due[]> {
    enforceServiceAuth('overdue:read');
    const duesRef = collection(db, 'dues');
    const q = query(duesRef, where('member_id', '==', memberId), where('year', '==', year), orderBy('created_at', 'asc'));
    const snap = await getDocs(q);
    const items = snap.docs.map(toDue);
    if (activeActor?.role === 'رئيس المجموعة') {
      return items.filter(d => d.groupId === activeActor?.groupId);
    }
    return items;
  },

  async getDueById(id: string): Promise<Due | null> {
    enforceServiceAuth('overdue:read');
    const snap = await getDoc(doc(db, 'dues', id));
    if (!snap.exists()) return null;
    const due = toDue(snap);
    if (activeActor?.role === 'رئيس المجموعة' && due.groupId !== activeActor.groupId) {
      throw new Error('غير مصرح بالوصول إلى مستحق لمجموعة أخرى.');
    }
    return due;
  },

  /**
   * Atomically records a payment, updates dues, creates payment record, and creates cash transaction.
   * Uses Firestore transaction to ensure atomicity.
   */
  async recordPaymentAtomic(data: {
    payment: Omit<PaymentRecord, 'id'>;
    duesToUpdate: { dueId: string; paidAmount: number; allocatedToFounding?: number; allocatedMonthIndices?: number[] }[];
    cashTransaction: Omit<CashTransaction, 'id' | 'createdAt'> & { idempotencyKey: string };
  }): Promise<{ paymentId: string; cashTransactionId: string }> {
    enforceServiceAuth('payment:write');
    const { payment, duesToUpdate, cashTransaction } = data;

    // Use the provided stable idempotency key (generated by caller from duesToPay)
    const cashIdempotencyKey = cashTransaction.idempotencyKey;
    // Derive payment idempotency key from cash key (replace prefix)
    const paymentIdempotencyKey = cashIdempotencyKey.replace(/^payment_/, 'payment_').replace(/^cash_/, 'payment_');
    if (paymentIdempotencyKey === cashIdempotencyKey) {
      // If already starts with payment_, use as-is for both
    }

    const existingPayment = await this.checkIdempotency(paymentIdempotencyKey);
    if (existingPayment) {
      throw new Error('تم تسجيل هذه الدفعة مسبقاً (مفتاح منع التكرار)');
    }

    return await runTransaction(db, async (transaction) => {
      // 1. Verify all dues exist and have enough remaining
      const dueRefs = duesToUpdate.map(d => doc(db, 'dues', d.dueId));
      const dueSnaps = await Promise.all(dueRefs.map(ref => transaction.get(ref)));

      for (let i = 0; i < duesToUpdate.length; i++) {
        const dueSnap = dueSnaps[i];
        const dueUpdate = duesToUpdate[i];
        if (!dueSnap.exists()) {
          throw new Error(`المستحق ${dueUpdate.dueId} غير موجود`);
        }
        const dueData = dueSnap.data();
        const remainingH = dueData.amount_remaining_halalas ?? 0;
        if (toHalalas(dueUpdate.paidAmount) > remainingH) {
          throw new Error(`المبلغ المدفوع يتجاوز المتبقي في المستحق ${dueUpdate.dueId}`);
        }
      }

      // 2. Update each due
      for (let i = 0; i < duesToUpdate.length; i++) {
        const dueUpdate = duesToUpdate[i];
        const dueRef = dueRefs[i];
        const dueSnap = dueSnaps[i];
        const dueData = dueSnap.data();
        if (!dueData) continue;

        const newPaidH = (dueData.amount_paid_halalas ?? 0) + toHalalas(dueUpdate.paidAmount);
        const newRemainingH = Math.max(0, (dueData.amount_due_halalas ?? 0) - newPaidH);
        let newStatus = dueData.status;
        if (newRemainingH === 0) newStatus = 'paid';
        else if (newPaidH > 0) newStatus = 'partial';
        else if (dueData.status === 'upcoming') newStatus = 'overdue';

        transaction.update(dueRef, {
          amount_paid_halalas: newPaidH,
          amount_remaining_halalas: newRemainingH,
          status: newStatus,
          updated_at: serverTimestamp(),
        });
      }

      // 3. Create payment record
      const paymentId = crypto.randomUUID();
      const paymentRef = doc(db, 'payments', paymentId);
      transaction.set(paymentRef, {
        member_id: payment.memberId,
        member_name: payment.memberName,
        national_id: payment.nationalId,
        group_id: payment.groupId,
        group_name: payment.groupName,
        year: payment.year,
        months_label: payment.monthsLabel,
        allocated_to_founding_halalas: Math.round((payment.allocatedToFounding ?? 0) * 100),
        allocated_month_indices: payment.allocatedMonthIndices,
        due_halalas_snapshot: Math.round(payment.dueAmount * 100),
        amount_halalas: Math.round(payment.amount * 100),
        remaining_halalas_snapshot: Math.round(payment.remainingAmount * 100),
        payment_method: payment.paymentMethod,
        date: payment.date,
        status: payment.status,
        notes: payment.notes,
        idempotency_key: paymentIdempotencyKey,
        created_at: serverTimestamp(),
      });

      // 4. Create cash transaction (income from subscription)
      const cashTxId = crypto.randomUUID();
      const cashTxRef = doc(db, 'cash_transactions', cashTxId);
      transaction.set(cashTxRef, {
        direction: cashTransaction.direction,
        category: cashTransaction.category,
        amount_halalas: Math.round(cashTransaction.amount * 100),
        date: cashTransaction.date,
        year: cashTransaction.year,
        member_id: cashTransaction.memberId ?? null,
        member_name: cashTransaction.memberName ?? null,
        group_id: cashTransaction.groupId ?? null,
        group_name: cashTransaction.groupName ?? null,
        source_type: cashTransaction.sourceType,
        source_id: cashTransaction.sourceId,
        notes: cashTransaction.notes,
        idempotency_key: cashIdempotencyKey,
        created_at: serverTimestamp(),
      });

      // 5. Record idempotency keys in financial_transactions
      const finTxRef1 = doc(db, 'financial_transactions', paymentIdempotencyKey);
      transaction.set(finTxRef1, {
        idempotency_key: paymentIdempotencyKey,
        type: 'payment',
        reference_id: paymentId,
        created_at: serverTimestamp(),
      });

      const finTxRef2 = doc(db, 'financial_transactions', cashIdempotencyKey);
      transaction.set(finTxRef2, {
        idempotency_key: cashIdempotencyKey,
        type: 'cash_transaction',
        reference_id: cashTxId,
        created_at: serverTimestamp(),
      });

      return { paymentId, cashTransactionId: cashTxId };
    });
  },

  async listPaymentsForMemberYear(memberId: string, year: number): Promise<PaymentRecord[]> {
    enforceServiceAuth('payment:read');
    const paymentsRef = collection(db, 'payments');
    const q = query(paymentsRef, where('member_id', '==', memberId), where('year', '==', year), orderBy('date', 'desc'));
    const snap = await getDocs(q);
    const items = snap.docs.map(toPayment);
    if (activeActor?.role === 'رئيس المجموعة') {
      return items.filter(p => p.groupId === activeActor?.groupId);
    }
    return items;
  },

  // ==================== CASH TRANSACTIONS ====================

  async listCashTransactions(params?: { year?: number; memberId?: string; groupId?: string; category?: CashTransactionCategory; direction?: CashTransactionDirection }): Promise<CashTransaction[]> {
    enforceServiceAuth('cash_transaction:read', params?.groupId);
    const txRef = collection(db, 'cash_transactions');
    let q = query(txRef, orderBy('created_at', 'desc'));

    if (params?.year) {
      q = query(txRef, where('year', '==', params.year), orderBy('created_at', 'desc'));
    } else if (params?.memberId) {
      q = query(txRef, where('member_id', '==', params.memberId), orderBy('created_at', 'desc'));
    } else if (params?.groupId) {
      q = query(txRef, where('group_id', '==', params.groupId), orderBy('created_at', 'desc'));
    } else if (params?.category) {
      q = query(txRef, where('category', '==', params.category), orderBy('created_at', 'desc'));
    } else if (params?.direction) {
      q = query(txRef, where('direction', '==', params.direction), orderBy('created_at', 'desc'));
    }

    const snap = await getDocs(q);
    return snap.docs.map(toCashTransaction);
  },

  async checkCashTransactionIdempotency(idempotencyKey: string): Promise<string | null> {
    if (!idempotencyKey) return null;
    const ref = collection(db, 'cash_transactions');
    const q = query(ref, where('idempotency_key', '==', idempotencyKey), limit(1));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs[0].id;
  },

  async createCashTransaction(data: Omit<CashTransaction, 'id' | 'createdAt'>): Promise<CashTransaction> {
    enforceServiceAuth('expense:write');
    const existingId = await this.checkCashTransactionIdempotency(data.idempotencyKey);
    if (existingId) {
      const existing = await getDoc(doc(db, 'cash_transactions', existingId));
      if (existing.exists()) return toCashTransaction(existing);
    }
    const id = crypto.randomUUID();
    const tx: CashTransaction = { ...data, id, createdAt: serverTimestamp() };
    await setDoc(doc(db, 'cash_transactions', id), {
      direction: tx.direction,
      category: tx.category,
      amount_halalas: Math.round(tx.amount * 100),
      amountHalalas: Math.round(tx.amount * 100),
      date: tx.date,
      year: tx.year,
      member_id: tx.memberId ?? null,
      member_name: tx.memberName ?? null,
      group_id: tx.groupId ?? null,
      group_name: tx.groupName ?? null,
      source_type: tx.sourceType,
      source_id: tx.sourceId,
      description: tx.description ?? '',
      notes: tx.notes ?? '',
      recorded_by: tx.recordedBy ?? '',
      idempotency_key: tx.idempotencyKey,
      created_at: serverTimestamp(),
    });
    return tx;
  },

  async createCashTransactionAtomic(data: Omit<CashTransaction, 'id' | 'createdAt'>): Promise<CashTransaction> {
    enforceServiceAuth('expense:write');
    const existingId = await this.checkCashTransactionIdempotency(data.idempotencyKey);
    if (existingId) {
      const existing = await getDoc(doc(db, 'cash_transactions', existingId));
      if (existing.exists()) return toCashTransaction(existing);
    }
    const id = crypto.randomUUID();
    const tx: CashTransaction = { ...data, id, createdAt: serverTimestamp() };
    const batch = writeBatch(db);
    batch.set(doc(db, 'cash_transactions', id), {
      direction: tx.direction,
      category: tx.category,
      amount_halalas: Math.round(tx.amount * 100),
      amountHalalas: Math.round(tx.amount * 100),
      date: tx.date,
      year: tx.year,
      member_id: tx.memberId ?? null,
      member_name: tx.memberName ?? null,
      group_id: tx.groupId ?? null,
      group_name: tx.groupName ?? null,
      source_type: tx.sourceType,
      source_id: tx.sourceId,
      description: tx.description ?? '',
      notes: tx.notes ?? '',
      recorded_by: tx.recordedBy ?? '',
      idempotency_key: tx.idempotencyKey,
      created_at: serverTimestamp(),
    });
    await batch.commit();
    return tx;
  },

  // ==================== OVERDUE QUERIES ====================

  /**
   * Gets overdue dues grouped by member and year, for the overdue page.
   * Returns dues with amountRemaining > 0 and status !== 'paid' and not future upcoming.
   */
  async getOverdueDues(params?: { year?: number; groupId?: string; memberId?: string }): Promise<{
    memberId: string;
    memberName: string;
    nationalId: string;
    groupId: string;
    groupName: string;
    year: number;
    dues: Due[];
    totalRemaining: number;
    overdueMonths: string[];
  }[]> {
    const effectiveGroupId =
      activeActor?.role === 'رئيس المجموعة' ? activeActor.groupId : params?.groupId;
    enforceServiceAuth('overdue:read', params?.groupId ?? effectiveGroupId);

    const duesRef = collection(db, 'dues');
    let q = query(duesRef, where('status', 'in', ['overdue', 'partial']), orderBy('created_at', 'desc'));

    if (effectiveGroupId) {
      q = query(duesRef, where('group_id', '==', effectiveGroupId), where('status', 'in', ['overdue', 'partial']), orderBy('created_at', 'desc'));
    } else if (params?.year) {
      q = query(duesRef, where('year', '==', params.year), where('status', 'in', ['overdue', 'partial']), orderBy('created_at', 'desc'));
    }

    const snap = await getDocs(q);
    const dues = snap.docs.map(toDue);

    // Filter out future upcoming dues that have no payment activity
    const filteredDues = dues.filter(d => {
      if (d.status === 'upcoming') return false;
      return d.amountRemaining > 0;
    });

    // Group by member + year
    const grouped = new Map<string, Due[]>();
    for (const due of filteredDues) {
      const key = `${due.memberId}_${due.year}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(due);
    }

    const result = Array.from(grouped.entries()).map(([key, memberDues]) => {
      const firstDue = memberDues[0];
      const totalRemaining = memberDues.reduce((sum, d) => sum + d.amountRemaining, 0);
      const overdueMonths = memberDues
        .filter(d => d.type === 'monthly' && d.status !== 'paid')
        .map(d => d.monthKey !== undefined ? d.monthKey : -1)
        .filter(idx => idx >= 0)
        .sort((a, b) => a - b);

      return {
        memberId: firstDue.memberId,
        memberName: firstDue.memberName,
        nationalId: firstDue.nationalId,
        groupId: firstDue.groupId,
        groupName: firstDue.groupName,
        year: firstDue.year,
        dues: memberDues,
        totalRemaining,
        overdueMonths: overdueMonths.map(idx => {
          const monthNames = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
          return monthNames[idx] ?? `شهر ${idx + 1}`;
        }),
      };
    });

    return result;
  },

  /**
   * Imports the 20 official members to Firestore.
   * Idempotent - prevents duplicates by checking nationalId or name+group.
   */
  async importOfficialMembers(membersData: Omit<Member, 'id' | 'serial'>[]): Promise<ImportResult> {
    enforceServiceAuth('member:write');
    const result: ImportResult = { imported: 0, skipped: 0, errors: [], details: [] };
    const membersRef = collection(db, 'members');
    
    // Get existing members to check for duplicates
    const existingSnap = await getDocs(membersRef);
    const existingByNationalId = new Map<string, string>();
    const existingByNameGroup = new Map<string, string>();
    
    existingSnap.docs.forEach(doc => {
      const data = doc.data();
      if (data.national_id) {
        existingByNationalId.set(data.national_id, doc.id);
      }
      existingByNameGroup.set(`${data.name}|${data.group_id}`, doc.id);
    });

    // Get current serial counter
    const counterRef = doc(db, 'counters', 'members_serial');
    const counterSnap = await getDoc(counterRef);
    let nextSerial = (counterSnap.exists() ? counterSnap.data().value : 0) + 1;

    const batch = writeBatch(db);
    const now = serverTimestamp();

    for (const memberData of membersData) {
      // Check for duplicates
      const nationalIdKey = memberData.nationalId?.trim() || '';
      const nameGroupKey = `${memberData.name.trim()}|${memberData.groupId}`;
      
      if (nationalIdKey && existingByNationalId.has(nationalIdKey)) {
        result.skipped++;
        result.details.push(`مكرر (رقم الهوية): ${memberData.name} - ${nationalIdKey}`);
        continue;
      }
      if (existingByNameGroup.has(nameGroupKey)) {
        result.skipped++;
        result.details.push(`مكرر (الاسم+المجموعة): ${memberData.name} - ${memberData.groupName}`);
        continue;
      }

      const id = crypto.randomUUID();
      const memberDoc = doc(membersRef, id);
      
      batch.set(memberDoc, {
        serial: nextSerial,
        name: memberData.name.trim(),
        national_id: memberData.nationalId?.trim() || '',
        birth_date: memberData.birthDate?.trim() || '',
        group_id: memberData.groupId,
        group_name: memberData.groupName,
        join_date: memberData.joinDate || new Date().toISOString().split('T')[0],
        member_status: memberData.memberStatus,
        subscription_status: memberData.subscriptionStatus,
        phone: memberData.phone || '',
        created_at: now,
      });

      // Also update member directory
      const dirRef = doc(db, 'member_directory', id);
      batch.set(dirRef, {
        name: memberData.name.trim(),
        group_id: memberData.groupId,
        group_name: memberData.groupName,
        member_status: memberData.memberStatus,
        is_eligible: isEligibleForFund(memberData.birthDate?.trim() || ''),
        updated_at: now,
      });

      existingByNationalId.set(nationalIdKey, id);
      existingByNameGroup.set(nameGroupKey, id);
      result.imported++;
      result.details.push(`تم الاستيراد: ${memberData.name} (الرقم التسلسلي: ${nextSerial})`);
      nextSerial++;
    }

    if (result.imported > 0) {
      // Update counter in batch
      batch.set(counterRef, { value: nextSerial - 1 }, { merge: true });
      await batch.commit();
    }

    return result;
  },

  // ==================== SESSION AUTH (Cookie-based) ====================

  async validateSession(sessionToken: string): Promise<SessionUser | null> {
    try {
      const sessionTokenHash = await hashToken(sessionToken);
      const sessionRef = doc(db, 'sessions', sessionTokenHash);
      const sessionSnap = await getDoc(sessionRef);
      
      if (!sessionSnap.exists()) return null;
      
      const sessionData = sessionSnap.data();
      if (sessionData.revoked_at) return null;
      
      const expiresAt = sessionData.expires_at?.toDate?.();
      if (!expiresAt || expiresAt < new Date()) return null;

      // Load user data
      const userRef = doc(db, 'system_users', sessionData.user_id);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) return null;
      
      const userData = userSnap.data();
      if (userData.status === 'معطل') return null;

      return {
        id: userSnap.id,
        uid: userSnap.id,
        name: userData.name,
        username: userData.username,
        role: userData.role,
        groupId: userData.group_id || null,
        groupName: userData.group_name || '',
        permissions: (userData.permissions ?? []) as PageId[],
        status: userData.status,
        createdAt: userData.created_at?.toDate?.() ?? new Date(),
      };
    } catch (error) {
      console.error('Validate session error:', error);
      return null;
    }
  },

  async logout(sessionToken: string): Promise<void> {
    try {
      const sessionTokenHash = await hashToken(sessionToken);
      const sessionRef = doc(db, 'sessions', sessionTokenHash);
      await updateDoc(sessionRef, { revoked_at: serverTimestamp() });
    } catch (error) {
      console.error('Logout error:', error);
    }
  },

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const userRef = doc(db, 'system_users', userId);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) return { ok: false, error: 'المستخدم غير موجود' };
      
      const userData = userSnap.data();
      const currentHash = await hashPassword(currentPassword);
      if (userData.password_hash !== currentHash) {
        return { ok: false, error: 'كلمة المرور الحالية غير صحيحة' };
      }

      const newHash = await hashPassword(newPassword);
      await updateDoc(userRef, { password_hash: newHash, updated_at: serverTimestamp() });
      return { ok: true };
    } catch (error) {
      console.error('Change password error:', error);
      return { ok: false, error: 'حدث خطأ أثناء تغيير كلمة المرور' };
    }
  },

  async listAuditLogs(filters?: { limit?: number; orderBy?: 'desc' | 'asc'; startAfter?: any }): Promise<AuditLog[]> {
    enforceServiceAuth('audit_log:read');
    try {
      const logsRef = collection(db, 'audit_logs');
      const q = query(
        logsRef,
        orderBy('timestamp', filters?.orderBy ?? 'desc'),
        limit(filters?.limit ?? 1000)
      );
      const snap = await getDocs(q);
      return snap.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          action: data.action,
          performedByUid: data.performedByUid,
          performedByName: data.performedByName,
          performedByRole: data.performedByRole,
          targetUserId: data.targetUserId,
          targetEntityType: data.targetEntityType,
          targetEntityId: data.targetEntityId,
          details: data.details ?? {},
          timestamp: data.timestamp?.toDate?.() ?? new Date(data.timestamp),
        } as AuditLog;
      });
    } catch (error) {
      console.error('Error listing audit logs:', error);
      return [];
    }
  },

  // ==================== NOTIFICATIONS ====================

  async listNotifications(params?: { 
    recipientUserId: string; 
    limit?: number; 
    unreadOnly?: boolean;
    startAfter?: any;
  }): Promise<Notification[]> {
    try {
      const notificationsRef = collection(db, 'notifications');
      // Query by recipient_user_id + created_at only (avoids composite index for unreadOnly)
      // If unreadOnly is true, we'll filter client-side after fetching
      let q = query(
        notificationsRef, 
        where('recipient_user_id', '==', params?.recipientUserId),
        orderBy('created_at', 'desc'),
        limit(params?.limit ?? 100) // fetch more if filtering client-side
      );
      
      const snap = await getDocs(q);
      let notifications = snap.docs.map(toNotification);
      
      // Client-side filter for unreadOnly to avoid composite index requirement
      if (params?.unreadOnly) {
        notifications = notifications.filter(n => !n.read);
        // Re-apply limit after filtering
        if (params?.limit) {
          notifications = notifications.slice(0, params.limit);
        }
      }
      
      return notifications;
    } catch (error) {
      console.error('Error listing notifications:', error);
      return [];
    }
  },

  async getUnreadNotificationCount(recipientUserId: string): Promise<number> {
    try {
      const notificationsRef = collection(db, 'notifications');
      const q = query(
        notificationsRef,
        where('recipient_user_id', '==', recipientUserId),
        where('read', '==', false)
      );
      const snap = await getDocs(q);
      return snap.size;
    } catch (error) {
      console.error('Error getting unread notification count:', error);
      return 0;
    }
  },

  async createNotification(notification: Omit<Notification, 'id' | 'createdAt'>): Promise<Notification> {
    // Rate Limiting: 100 notifications per minute per user (قرار رقم 7)
    const rateLimitOk = await this.checkNotificationRateLimit(notification.recipientUserId);
    if (!rateLimitOk) {
      throw new Error('Rate limit exceeded: Maximum 100 notifications per minute per user');
    }

    const id = crypto.randomUUID();
    const notif: Notification = { ...notification, id, createdAt: new Date() };
    
    // Check for duplicate using dedupeKey
    if (notification.dedupeKey) {
      const existing = await this.checkNotificationDedupe(notification.dedupeKey);
      if (existing) {
        return existing;
      }
    }

    await setDoc(doc(db, 'notifications', id), {
      recipient_user_id: notif.recipientUserId,
      type: notif.type,
      priority: notif.priority,
      title: notif.title,
      description: notif.description,
      entity_type: notif.entityType,
      entity_id: notif.entityId,
      created_at: serverTimestamp(),
      read: notif.read,
      read_at: notif.readAt ? Timestamp.fromDate(notif.readAt) : null,
      dedupe_key: notif.dedupeKey,
      action_url: notif.actionUrl,
      metadata: notif.metadata ?? {},
    });

    // Record this notification for rate limiting
    await this.recordNotificationForRateLimit(notification.recipientUserId);

    return notif;
  },

  async checkNotificationRateLimit(userId: string): Promise<boolean> {
    if (!userId) return true;
    try {
      const now = new Date();
      const minuteKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
      const counterRef = doc(db, 'notification_rate_limits', `${userId}_${minuteKey}`);
      const snap = await getDoc(counterRef);
      const count = snap.exists() ? (snap.data().count || 0) : 0;
      return count < 100; // 100 per minute limit
    } catch (error) {
      console.error('Error checking notification rate limit:', error);
      return true; // Allow on error (fail open)
    }
  },

  async recordNotificationForRateLimit(userId: string): Promise<void> {
    if (!userId) return;
    try {
      const now = new Date();
      const minuteKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
      const counterRef = doc(db, 'notification_rate_limits', `${userId}_${minuteKey}`);
      const snap = await getDoc(counterRef);
      const count = snap.exists() ? (snap.data().count || 0) : 0;
      
      await setDoc(counterRef, {
        user_id: userId,
        minute_key: minuteKey,
        count: count + 1,
        updated_at: serverTimestamp(),
      }, { merge: true });
    } catch (error) {
      console.error('Error recording notification for rate limit:', error);
    }
  },

  async createNotificationsForUsers(
    userIds: string[], 
    notification: Omit<Notification, 'id' | 'createdAt' | 'recipientUserId'>
  ): Promise<Notification[]> {
    // Rate Limiting: Check all users before creating (100/minute/user)
    for (const userId of userIds) {
      const rateLimitOk = await this.checkNotificationRateLimit(userId);
      if (!rateLimitOk) {
        console.warn(`Rate limit exceeded for user ${userId}, skipping notification`);
        // Remove this user from the list
        userIds = userIds.filter(id => id !== userId);
      }
    }

    const batch = writeBatch(db);
    const notifications: Notification[] = [];
    const now = new Date();

    for (const userId of userIds) {
      const id = crypto.randomUUID();
      const notif: Notification = { 
        ...notification, 
        id, 
        recipientUserId: userId, 
        createdAt: now 
      };
      notifications.push(notif);

      // Check dedupe per user
      if (notification.dedupeKey) {
        const userDedupeKey = `${notification.dedupeKey}_${userId}`;
        const existing = await this.checkNotificationDedupe(userDedupeKey);
        if (existing) {
          continue; // Skip this user, already has this notification
        }
        notif.dedupeKey = userDedupeKey;
      }

      batch.set(doc(db, 'notifications', id), {
        recipient_user_id: notif.recipientUserId,
        type: notif.type,
        priority: notif.priority,
        title: notif.title,
        description: notif.description,
        entity_type: notif.entityType,
        entity_id: notif.entityId,
        created_at: serverTimestamp(),
        read: notif.read,
        read_at: notif.readAt ? Timestamp.fromDate(notif.readAt) : null,
        dedupe_key: notif.dedupeKey,
        action_url: notif.actionUrl,
        metadata: notif.metadata ?? {},
      });
    }

    if (notifications.length > 0) {
      await batch.commit();
      // Record rate limit for all created notifications
      await Promise.all(notifications.map(n => this.recordNotificationForRateLimit(n.recipientUserId)));
    }

    return notifications;
  },

  async checkNotificationDedupe(dedupeKey: string): Promise<Notification | null> {
    if (!dedupeKey) return null;
    try {
      const notificationsRef = collection(db, 'notifications');
      const q = query(
        notificationsRef,
        where('dedupe_key', '==', dedupeKey),
        limit(1)
      );
      const snap = await getDocs(q);
      if (snap.empty) return null;
      return toNotification(snap.docs[0]);
    } catch (error) {
      console.error('Error checking notification dedupe:', error);
      return null;
    }
  },

  async markNotificationAsRead(notificationId: string, recipientUserId: string): Promise<void> {
    try {
      const notifRef = doc(db, 'notifications', notificationId);
      const snap = await getDoc(notifRef);
      if (!snap.exists()) return;
      
      const data = snap.data();
      if (data.recipient_user_id !== recipientUserId) {
        throw new Error('Unauthorized: Notification belongs to another user');
      }

      await updateDoc(notifRef, {
        read: true,
        read_at: serverTimestamp(),
      });
    } catch (error) {
      console.error('Error marking notification as read:', error);
      throw error;
    }
  },

  async markAllNotificationsAsRead(recipientUserId: string): Promise<void> {
    try {
      const notificationsRef = collection(db, 'notifications');
      const q = query(
        notificationsRef,
        where('recipient_user_id', '==', recipientUserId),
        where('read', '==', false)
      );
      const snap = await getDocs(q);
      
      if (snap.empty) return;

      const batch = writeBatch(db);
      for (const docSnap of snap.docs) {
        batch.update(docSnap.ref, {
          read: true,
          read_at: serverTimestamp(),
        });
      }
      await batch.commit();
    } catch (error) {
      console.error('Error marking all notifications as read:', error);
      throw error;
    }
  },

  async deleteNotification(notificationId: string, recipientUserId: string): Promise<void> {
    try {
      const notifRef = doc(db, 'notifications', notificationId);
      const snap = await getDoc(notifRef);
      if (!snap.exists()) return;
      
      const data = snap.data();
      if (data.recipient_user_id !== recipientUserId) {
        throw new Error('Unauthorized: Notification belongs to another user');
      }

      // Soft delete - mark as deleted instead of actually deleting
      await updateDoc(notifRef, {
        deleted: true,
        deleted_at: serverTimestamp(),
      });
    } catch (error) {
      console.error('Error deleting notification:', error);
      throw error;
    }
  },

  async getFundBalance(): Promise<{ current_balance: number; total_income: number; total_expense: number; net: number }> {
    enforceServiceAuth('cash_transaction:read');
    const txRef = collection(db, 'cash_transactions');
    const q = query(txRef);
    const snap = await getDocs(q);
    let totalIncome = 0;
    let totalExpense = 0;
    let currentBalance = 0;
    
    for (const docSnap of snap.docs) {
      const data = docSnap.data();
      const amount = data.amount_halalas ?? 0;
      if (data.direction === 'income') {
        totalIncome += amount;
      } else {
        totalExpense += amount;
      }
      if (data.running_balance_halalas !== undefined) {
        currentBalance = data.running_balance_halalas;
      }
    }
    
    return {
      current_balance: fromHalalas(currentBalance),
      total_income: fromHalalas(totalIncome),
      total_expense: fromHalalas(totalExpense),
      net: fromHalalas(totalIncome - totalExpense),
    };
  },

  // Seed 20 default members with a default group (Admin-only explicit action)
  async seedDefaultMembersIfNeeded(): Promise<{ ok: boolean; created?: number; error?: string }> {
    enforceServiceAuth('member:write');
    try {
      const existingMembers = await this.listMembers({});
      if (existingMembers.length > 0) {
        return { ok: true, created: 0 };
      }

      // Create default group first
      const groupId = crypto.randomUUID();
      const now = serverTimestamp();
      
      await setDoc(doc(db, 'groups', groupId), {
        name: 'مجموعة الصندوق',
        description: 'المجموعة الأساسية لأعضاء الصندوق',
        leaderId: null,
        leaderName: '',
        created_at: now,
        status: 'نشط',
      });

      // 20 members from client specification
      const members = [
        'عبدالله بن شاكر الشريف',
        'مازن عبدالله',
        'شاكر عبدالله',
        'خالد عبدالله',
        'فيصل عبدالله',
        'فراس فيصل',
        'هشام بن فيصل',
        'سليمان عبدالله الشريف',
        'سيف سليمان',
        'هيثم بن سيف',
        'جميل سليمان',
        'أيمن سليمان',
        'طارق سليمان',
        'خالد سليمان',
        'طلال سليمان',
        'شرف عبدالله الشريف',
        'عبدالله شرف',
        'عمر بن شرف',
        'مهند شرف',
        'عمار شرف',
      ];

      let created = 0;
      for (let i = 0; i < members.length; i++) {
        try {
          await this.createMember({
            name: members[i],
            nationalId: `AUTO-${Date.now()}-${i}`, // placeholder, manager will update
            birthDate: '1990-01-01', // placeholder
            groupId,
            groupName: 'مجموعة الصندوق',
            memberStatus: 'نشط',
            subscriptionStatus: 'متأخر',
            joinDate: new Date().toISOString().split('T')[0],
          });
          created++;
        } catch (memberError) {
          console.warn(`Failed to create member ${members[i]}:`, memberError);
        }
      }

      return { ok: true, created };
    } catch (error: any) {
      console.error('Error seeding default members:', error);
      return { ok: false, error: error.message || 'فشل إنشاء الأعضاء الافتراضيين' };
    }
  },
};

// Simple password hashing using Web Crypto API (SHA-256)
// In production, use bcrypt or scrypt via Cloud Function
export async function hashPassword(password: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(password + 'supervision-fund-salt-2024');
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function hashToken(token: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(token);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

function getMonthName(monthIdx: number): string {
  const months = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  return months[monthIdx] ?? `شهر ${monthIdx + 1}`;
}