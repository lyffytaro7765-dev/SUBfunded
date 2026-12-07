import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  CalendarPlus,
  Check,
  Clock,
  Minus,
  X as XIcon,
  Coins,
  CalendarDays,
  Calculator,
  Search,
  Pencil,
  ShieldAlert,
  SlidersHorizontal,
  RefreshCw,
  FileText,
  Loader2,
  X,
  CalendarCheck,
} from 'lucide-react';
import {
  Member,
  MemberYearSubscription,
  MonthCellStatus,
  SystemUser,
  YearConfig,
  Due,
  PageId,
} from '../types';
import { ARABIC_MONTHS } from '../data/mockData';
import { EmptyState, Modal, PageHeader, StatCard, StatusIndicator } from '../components/ui/SharedUI';
import {
  addCurrency,
  computeMemberYearTotals,
  createDefaultSubscription,
  formatCurrency,
  getDefaultActiveYear,
  isEligibleForFund,
  isFutureScheduledYear,
  roundCurrency,
  toHalalas,
} from '../utils/formatters';

function MonthCellBadge({
  status,
  paidAmt,
  monthlyFee,
  disabled,
  onClick,
}: {
  status: MonthCellStatus;
  paidAmt: number;
  monthlyFee: number;
  disabled: boolean;
  onClick: () => void;
}) {
  const styles: Record<MonthCellStatus, string> = {
    paid: 'bg-[#16A36A]/12 text-[#16A36A] border-[#16A36A]/30 hover:bg-[#16A36A]/20',
    overdue: 'bg-[#DC5555]/12 text-[#DC5555] border-[#DC5555]/30 hover:bg-[#DC5555]/20',
    partial: 'bg-[#E99A35]/15 text-[#C67B1B] border-[#E99A35]/35 hover:bg-[#E99A35]/25',
    upcoming: 'bg-slate-100 text-[#5A687A] border-slate-200 hover:bg-slate-200/70',
  };

  const titleMap: Record<MonthCellStatus, string> = {
    paid: `مسدد (${paidAmt}/${monthlyFee})`,
    overdue: `متأخر (0/${monthlyFee})`,
    partial: `مسدد جزئياً (${paidAmt} من ${monthlyFee})`,
    upcoming: 'لم يُسدد بعد',
  };

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={disabled ? titleMap[status] : `${titleMap[status]} — اضغط لتبديل الحالة`}
      className={`w-8 h-7 rounded-md border text-[11px] font-bold inline-flex items-center justify-center transition-colors ${
        disabled ? 'cursor-default opacity-90' : 'cursor-pointer'
      } ${styles[status]}`}
    >
      {status === 'paid' && <Check className="w-3.5 h-3.5" />}
      {status === 'overdue' && <XIcon className="w-3.5 h-3.5" />}
      {status === 'partial' && <Clock className="w-3.5 h-3.5" />}
      {status === 'upcoming' && <Minus className="w-3.5 h-3.5" />}
    </button>
  );
}

export function SubscriptionsPage({
  members,
  yearConfigs,
  subscriptions,
  dues,
  currentUser,
  onAddYearConfig,
  onUpdateYearConfig,
  onToggleMonthStatus,
  onUpdateSubscriptionDetails,
  onCreateDuesForYear,
  onRefreshDues,
  onSelectMember,
  onNavigate,
  notify,
}: {
  members: Member[];
  yearConfigs: YearConfig[];
  subscriptions: MemberYearSubscription[];
  dues: Due[];
  currentUser: SystemUser;
  onAddYearConfig: (config: YearConfig) => Promise<{ ok: boolean; error?: string }>;
  onUpdateYearConfig: (config: YearConfig) => void;
  onToggleMonthStatus: (memberId: string, year: number, monthIndex: number) => void;
  onUpdateSubscriptionDetails: (
    memberId: string,
    year: number,
    foundingPaidAmount: number,
    monthPaidAmounts: number[]
  ) => void;
  onCreateDuesForYear: (year: number) => Promise<{ ok: boolean; error?: string; created?: number }>;
  onRefreshDues: (year?: number) => Promise<void>;
  onSelectMember: (memberId: string) => void;
  onNavigate?: (page: PageId) => void;
  notify: (message: string, type?: 'success' | 'info' | 'warning') => void;
}) {
  const isGroupLeader = currentUser.role === 'رئيس المجموعة';
  const canEdit = currentUser.role === 'مدير الصندوق';

  const scopedMembers =
    isGroupLeader && currentUser.groupId
      ? members.filter((m) => m.groupId === currentUser.groupId)
      : members;

  // Eligible members for fund (15+ years old) - only these participate in fund
  const eligibleMembers = scopedMembers.filter((m) => isEligibleForFund(m.birthDate));

  const [selectedYear, setSelectedYear] = useState<number>(() =>
    getDefaultActiveYear(yearConfigs)
  );
  const [search, setSearch] = useState('');
  const [addYearOpen, setAddYearOpen] = useState(false);
  const [editYearOpen, setEditYearOpen] = useState(false);
  const [creatingDues, setCreatingDues] = useState(false);

  const [newYear, setNewYear] = useState<number>(2036);
  const [newFoundingFee, setNewFoundingFee] = useState(200);
  const [newMonthlyFee, setNewMonthlyFee] = useState(50);
  const [yearError, setYearError] = useState('');

  const activeConfig =
    yearConfigs.find((y) => y.year === selectedYear) ?? yearConfigs[0] ?? { foundingFee: 200, monthlyFee: 50, monthsCount: 12, year: selectedYear };

  const [editFoundingFee, setEditFoundingFee] = useState(activeConfig?.foundingFee ?? 200);
  const [editMonthlyFee, setEditMonthlyFee] = useState(activeConfig?.monthlyFee ?? 50);

  // Track if user is actively editing year fees to prevent prop-sync conflicts
  const isEditingYearFeesRef = useRef(false);

  // Detailed member-month partial edit modal
  const [detailEditMember, setDetailEditMember] = useState<Member | null>(null);
  const [detailFoundingPaid, setDetailFoundingPaid] = useState<number>(0);
  const [detailMonthAmounts, setDetailMonthAmounts] = useState<number[]>(Array(12).fill(0));

  const openDetailEdit = (member: Member) => {
    const sub =
      subscriptions.find((s) => s.memberId === member.id && s.year === selectedYear) ??
      createDefaultSubscription(member.id, selectedYear);
    const totals = computeMemberYearTotals(sub, activeConfig);
    setDetailEditMember(member);
    setDetailFoundingPaid(totals.foundingPaid);
    setDetailMonthAmounts(
      totals.monthPaidAmounts.length === 12 ? [...totals.monthPaidAmounts] : Array(12).fill(0)
    );
  };

  const expectedAnnualPerMember = roundCurrency(
    (activeConfig?.foundingFee ?? 0) +
      (activeConfig?.monthlyFee ?? 0) * (activeConfig?.monthsCount ?? 12)
  );

  // Compute dynamic totals from dues, fallback to expected from eligibleMembers if no dues created yet
  const yearDues = dues.filter(d => d.year === selectedYear);
  const foundingDues = yearDues.filter(d => d.type === 'founding');
  const monthlyDues = yearDues.filter(d => d.type === 'monthly');
  
  const hasDues = foundingDues.length > 0 || monthlyDues.length > 0;
  const expectedFoundingTotal = roundCurrency((activeConfig?.foundingFee ?? 0) * eligibleMembers.length);
  const expectedMonthlyTotal = roundCurrency((activeConfig?.monthlyFee ?? 0) * (activeConfig?.monthsCount ?? 12) * eligibleMembers.length);
  const expectedTotalFromMembers = expectedFoundingTotal + expectedMonthlyTotal;

  let expectedTotalFund = hasDues
    ? foundingDues.reduce((sum, d) => sum + d.amountDue, 0) + monthlyDues.reduce((sum, d) => sum + d.amountDue, 0)
    : expectedTotalFromMembers;
  let totalCollectedFund = hasDues
    ? foundingDues.reduce((sum, d) => sum + d.amountPaid, 0) + monthlyDues.reduce((sum, d) => sum + d.amountPaid, 0)
    : 0;
  let totalRemainingFund = hasDues
    ? foundingDues.reduce((sum, d) => sum + d.amountRemaining, 0) + monthlyDues.reduce((sum, d) => sum + d.amountRemaining, 0)
    : expectedTotalFromMembers;

  const totalFoundingAll = roundCurrency(activeConfig.foundingFee * eligibleMembers.length);

  const filteredMembers = eligibleMembers.filter((m) =>
    !search.trim()
      ? true
      : m.name.includes(search.trim()) ||
        m.groupName.includes(search.trim()) ||
        String(m.serial).includes(search.trim()) ||
        (m.nationalId ?? '').includes(search.trim())
  );

  const handleCreateYear = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!Number.isInteger(newYear) || newYear < 1300 || newYear > 2200) {
      setYearError('يرجى إدخال سنة مالية صحيحة (مثال: 1447 أو 2027).');
      return;
    }
    const res = await onAddYearConfig({
      year: newYear,
      foundingFee: Math.max(0, newFoundingFee),
      monthlyFee: Math.max(0, newMonthlyFee),
      monthsCount: 12,
    });
    if (!res.ok) {
      setYearError(res.error ?? 'تعذر إضافة السنة المالية.');
      return;
    }
    setYearError('');
    setSelectedYear(newYear);
    setAddYearOpen(false);
  };

  const handleCreateDues = async () => {
    if (!activeConfig) return;
    setCreatingDues(true);
    try {
      const result = await onCreateDuesForYear(selectedYear);
      if (result.ok) {
        notify(`تم إنشاء ${result.created} مستحق بنجاح للسنة ${selectedYear}.`, 'success');
      } else {
        notify(result.error ?? 'فشل إنشاء المستحقات.', 'warning');
      }
    } catch (error) {
      console.error('Error creating dues:', error);
      notify('فشل إنشاء المستحقات. يرجى المحاولة مرة أخرى.', 'warning');
    } finally {
      setCreatingDues(false);
    }
  };

  const handleRefresh = async () => {
    await onRefreshDues(selectedYear);
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      <PageHeader
        title="الاشتراكات والرسوم"
        description="إدارة رسوم التأسيس السنوية والاشتراكات الشهرية للأعضاء ومتابعة جدول السداد السنوي (يدعم السنوات الهجرية والميلادية)."
        action={
          <div className="w-full sm:w-auto grid grid-cols-1 min-[420px]:grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="min-h-[44px] px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-bold text-[#123B70] focus:outline-none focus:border-[#2878C8]"
              aria-label="اختيار السنة المالية"
            >
              {yearConfigs.map((cfg) => (
                <option key={cfg.year} value={cfg.year}>
                  السنة المالية {cfg.year}
                </option>
              ))}
            </select>
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setEditFoundingFee(activeConfig.foundingFee);
                    setEditMonthlyFee(activeConfig.monthlyFee);
                    setEditYearOpen(true);
                  }}
                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 rounded-xl bg-white border border-slate-200 hover:border-[#2878C8] text-[#172B45] text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Pencil className="w-4 h-4 text-[#2878C8]" />
                  <span>تعديل رسوم {activeConfig.year}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const maxY =
                      yearConfigs.length > 0
                        ? Math.max(...yearConfigs.map((y) => y.year))
                        : 2035;
                    setNewYear(maxY + 1);
                    setYearError('');
                    setAddYearOpen(true);
                  }}
                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <CalendarPlus className="w-4 h-4" />
                  <span>سنة مالية جديدة</span>
                </button>
                {activeConfig && (
                  <button
                    type="button"
                    onClick={handleCreateDues}
                    disabled={creatingDues}
                    className="col-span-full sm:col-span-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl bg-[#16A36A] hover:bg-[#128a59] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50"
                    title="إنشاء مستحقات التأسيس والأشهر لجميع الأعضاء النشطين لهذه السنة"
                  >
                    {creatingDues ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        <span>جاري الإنشاء...</span>
                      </>
                    ) : (
                      <>
                        <FileText className="w-4 h-4 shrink-0" />
                        <span className="truncate">
                          إنشاء مستحقات ({eligibleMembers.length} عضو × {1 + activeConfig.monthsCount} مستحق)
                        </span>
                      </>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="col-span-full sm:col-span-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 rounded-xl bg-white border border-slate-200 hover:border-[#2878C8] text-[#172B45] text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4 text-[#2878C8]" />
                  <span>تحديث</span>
                </button>
              </>
            )}
          </div>
        }
      />
      {isGroupLeader && (
        <div className="bg-[#EAF3FC] border border-[#4A90D9]/35 rounded-xl px-4 py-3 flex items-center gap-2.5 text-xs text-[#123B70]">
          <ShieldAlert className="w-4 h-4 text-[#2878C8] shrink-0" />
          <span>
            أنت تعرض جدول اشتراكات أعضاء <strong>{currentUser.groupName}</strong> فقط (للاطلاع دون
            صلاحية التعديل).
          </span>
        </div>
      )}

      {/* Top Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 sm:gap-4">
        <StatCard
          title="السنة المالية المختارة"
          value={`${activeConfig.year}`}
          subtitle="حسابات مستقلة عن السنوات الأخرى"
          icon={CalendarDays}
          accent="royal"
        />
        <StatCard
          title="إجمالي رسوم التأسيس"
          value={formatCurrency(foundingDues.reduce((sum, d) => sum + d.amountDue, 0))}
          subtitle={`${formatCurrency(activeConfig.foundingFee)} × ${eligibleMembers.length} عضواً`}
          icon={Coins}
          accent="blue"
        />
        <StatCard
          title="الاشتراك الشهري المعتمد"
          value={formatCurrency(activeConfig.monthlyFee)}
          subtitle={`الالتزام السنوي للفرد: ${formatCurrency(expectedAnnualPerMember)}`}
          icon={Calculator}
          accent="amber"
        />
        <StatCard
          title="إجمالي المستحق الفعلي"
          value={formatCurrency(expectedTotalFund)}
          subtitle={`المحصل: ${formatCurrency(totalCollectedFund)} · المتبقي: ${formatCurrency(totalRemainingFund)}`}
          icon={Check}
          accent={totalRemainingFund > 0 ? 'amber' : 'green'}
        />
      </div>

      {/* Year Fee Settings Summary Strip */}
      <div className="bg-white rounded-xl border border-slate-200/80 p-4 sm:p-5 shadow-[0_1px_3px_rgba(18,59,112,0.04)]">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-[#172B45]">
              إعدادات الرسوم للسنة المالية {activeConfig.year}
            </h3>
            <p className="text-xs text-[#5A687A] mt-0.5">
              تتكرر رسوم التأسيس سنوياً، ولا يؤثر تعديل رسوم هذه السنة على حسابات السنوات السابقة.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 text-center">
            <div className="px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200/70">
              <div className="text-[11px] text-[#5A687A]">رسوم التأسيس</div>
              <div className="text-sm font-bold text-[#123B70] mt-0.5 tabular-nums">
                {formatCurrency(activeConfig.foundingFee)}
              </div>
            </div>
            <div className="px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200/70">
              <div className="text-[11px] text-[#5A687A]">الاشتراك الشهري</div>
              <div className="text-sm font-bold text-[#2878C8] mt-0.5 tabular-nums">
                {formatCurrency(activeConfig.monthlyFee)}
              </div>
            </div>
            <div className="px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200/70">
              <div className="text-[11px] text-[#5A687A]">عدد الأشهر</div>
              <div className="text-sm font-bold text-[#172B45] mt-0.5 tabular-nums">
                {activeConfig.monthsCount} شهراً
              </div>
            </div>
            <div className="px-3 py-2.5 rounded-xl bg-[#EAF3FC] border border-[#4A90D9]/30">
              <div className="text-[11px] text-[#123B70]">إجمالي الفرد السنوي</div>
              <div className="text-sm font-bold text-[#123B70] mt-0.5 tabular-nums">
                {formatCurrency(expectedAnnualPerMember)}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Dues Creation Status */}
      {activeConfig && foundingDues.length === 0 && monthlyDues.length === 0 && canEdit && (
        <div className="bg-[#FEF3C7] border border-[#FCD34D] rounded-xl px-4 py-3 flex items-center gap-2.5 text-xs text-[#92400E]">
          <Clock className="w-4 h-4 shrink-0" />
          <span>
            لم يتم إنشاء المستحقات لهذه السنة بعد. اضغط <strong>"إنشاء المستحقات"</strong> لتوليد مستحقات التأسيس والأشهر للأعضاء النشطين.
          </span>
        </div>
      )}

      {/* Table Controls & Color Legend */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-[0_1px_3px_rgba(18,59,112,0.04)] overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="relative w-full lg:w-80">
            <Search className="w-4 h-4 text-[#5A687A] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث بالرقم التسلسلي أو الاسم أو المجموعة..."
              className={`w-full min-h-[44px] pr-10 ${search ? 'pl-11' : 'pl-3.5'} rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs sm:text-sm focus:bg-white focus:outline-none focus:border-[#2878C8]`}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="مسح البحث"
                className="absolute left-0 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] rounded-lg inline-flex items-center justify-center text-[#5A687A] hover:text-[#172B45] hover:bg-slate-200/60 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 sm:gap-4 text-xs font-semibold">
            <span className="inline-flex items-center gap-1.5 text-[#127C51]">
              <span className="w-3 h-3 rounded bg-[#16A36A]/20 border border-[#16A36A]" />
              مسدد
            </span>
            <span className="inline-flex items-center gap-1.5 text-[#B83838]">
              <span className="w-3 h-3 rounded bg-[#DC5555]/20 border border-[#DC5555]" />
              متأخر
            </span>
            <span className="inline-flex items-center gap-1.5 text-[#A6630C]">
              <span className="w-3 h-3 rounded bg-[#E99A35]/20 border border-[#E99A35]" />
              مسدد جزئياً
            </span>
            <span className="inline-flex items-center gap-1.5 text-[#5A687A]">
              <span className="w-3 h-3 rounded bg-slate-200 border border-slate-300" />
              قادم
            </span>
          </div>
        </div>

        {filteredMembers.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={CalendarCheck}
              title="لا توجد بيانات اشتراكات مطابقة"
              description="تحقق من كلمات البحث أو أضف أعضاء مؤهلين لعرض جدول الاشتراكات."
              action={
                search ? (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="min-h-[44px] px-4 rounded-xl bg-[#EAF3FC] text-[#2878C8] text-sm font-semibold hover:bg-[#d8ebfc] transition-colors inline-flex items-center justify-center cursor-pointer"
                  >
                    مسح البحث
                  </button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            {/* Mobile Cards Matrix View */}
            <div className="md:hidden divide-y divide-slate-100">
              {filteredMembers.map((member) => {
                const sub =
                  subscriptions.find(
                    (s) => s.memberId === member.id && s.year === selectedYear
                  ) ?? createDefaultSubscription(member.id, selectedYear);
                const totals = computeMemberYearTotals(sub, activeConfig);
                const isFutureUntouched =
                  isFutureScheduledYear(selectedYear) &&
                  toHalalas(totals.totalPaid) === 0 &&
                  !sub.months.some((m) => m === 'overdue' || m === 'partial');

                const memberDues = yearDues.filter((d) => d.memberId === member.id);
                const foundingDue = memberDues.find((d) => d.type === 'founding');
                const monthlyDuesMember = memberDues.filter((d) => d.type === 'monthly');
                const foundingStatus = foundingDue?.status ?? 'upcoming';
                const foundingPaid = foundingDue?.amountPaid ?? 0;

                const yearStatusLabel =
                  toHalalas(totals.remaining) === 0 && toHalalas(totals.totalDue) > 0
                    ? 'مسدد'
                    : toHalalas(totals.totalPaid) > 0
                      ? 'مسدد جزئياً'
                      : isFutureUntouched
                        ? 'قادم'
                        : 'متأخر';

                return (
                  <div key={member.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-bold text-[#5A687A] tabular-nums">
                            #{member.serial}
                          </span>
                          <button
                            type="button"
                            onClick={() => onSelectMember(member.id)}
                            className="text-sm font-bold text-[#123B70] hover:underline truncate text-right cursor-pointer"
                          >
                            {member.name}
                          </button>
                        </div>
                        <div className="text-xs text-[#5A687A] mt-0.5 truncate">{member.groupName}</div>
                      </div>
                      <StatusIndicator
                        label={yearStatusLabel}
                        tone={
                          yearStatusLabel === 'مسدد'
                            ? 'success'
                            : yearStatusLabel === 'مسدد جزئياً'
                              ? 'warning'
                              : yearStatusLabel === 'قادم'
                                ? 'neutral'
                                : 'danger'
                        }
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200/70 text-xs">
                      <span className="text-[#5A687A] font-medium">رسوم التأسيس:</span>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold tabular-nums ${
                          foundingStatus === 'paid'
                            ? 'bg-[#16A36A]/10 text-[#127C51]'
                            : foundingStatus === 'partial'
                              ? 'bg-[#E99A35]/15 text-[#A6630C]'
                              : isFutureUntouched
                                ? 'bg-slate-200/70 text-[#5A687A]'
                                : 'bg-[#DC5555]/10 text-[#B83838]'
                        }`}
                      >
                        {formatCurrency(foundingPaid, '')} / {formatCurrency(activeConfig.foundingFee, '')} ر.س
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 p-2.5 rounded-xl bg-[#F8FAFC] text-center text-xs tabular-nums">
                      <div>
                        <div className="text-[11px] text-[#5A687A]">المستحق</div>
                        <div className="font-bold text-[#172B45] mt-0.5">{formatCurrency(totals.totalDue)}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#5A687A]">المدفوع</div>
                        <div className="font-bold text-[#127C51] mt-0.5">{formatCurrency(totals.totalPaid)}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#5A687A]">المتبقي</div>
                        <div
                          className={`font-bold mt-0.5 ${
                            totals.remaining > 0
                              ? isFutureUntouched
                                ? 'text-[#5A687A]'
                                : 'text-[#B83838]'
                              : 'text-[#5A687A]'
                          }`}
                        >
                          {formatCurrency(totals.remaining)}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 min-[400px]:grid-cols-4 gap-1.5">
                      {ARABIC_MONTHS.slice(0, activeConfig.monthsCount).map((month, monthIdx) => {
                        const due = monthlyDuesMember.find((d) => d.monthKey === monthIdx);
                        const status = (due?.status as MonthCellStatus) ?? (isFutureUntouched ? 'upcoming' : 'overdue');
                        const paidAmt = due?.amountPaid ?? 0;
                        const cellBg =
                          status === 'paid'
                            ? 'bg-[#16A36A]/10 text-[#127C51] border-[#16A36A]/25'
                            : status === 'partial'
                              ? 'bg-[#E99A35]/12 text-[#A6630C] border-[#E99A35]/30'
                              : status === 'overdue'
                                ? 'bg-[#DC5555]/10 text-[#B83838] border-[#DC5555]/25'
                                : 'bg-slate-50 text-[#5A687A] border-slate-200';
                        return (
                          <button
                            key={monthIdx}
                            type="button"
                            disabled={!canEdit}
                            onClick={() => onNavigate?.('payments')}
                            className={`rounded-xl border p-2 text-center transition-colors ${cellBg} ${
                              canEdit ? 'cursor-pointer active:scale-[0.98]' : 'cursor-default'
                            }`}
                          >
                            <div className="text-[11px] font-bold truncate">{month}</div>
                            <div className="text-[10px] font-semibold tabular-nums mt-0.5">
                              {paidAmt}/{activeConfig.monthlyFee}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => openDetailEdit(member)}
                        className="w-full min-h-[44px] rounded-xl bg-[#EAF3FC] hover:bg-[#dbeafa] text-[#123B70] text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <SlidersHorizontal className="w-4 h-4 text-[#2878C8]" />
                        <span>تعديل المبالغ الجزئية للأشهر</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Desktop Horizontally Scrollable Matrix Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-right border-collapse min-w-[1280px]">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-slate-200 text-xs font-bold text-[#5A687A]">
                    <th className="py-3.5 px-3 text-center whitespace-nowrap">الرقم</th>
                    <th className="py-3.5 px-4 sticky right-0 bg-[#F8FAFC] z-10 border-l border-slate-200/70 min-w-[160px]">
                      اسم العضو
                    </th>
                    <th className="py-3.5 px-3 text-center whitespace-nowrap">رسوم التأسيس</th>
                    {ARABIC_MONTHS.slice(0, activeConfig.monthsCount).map((m) => (
                      <th key={m} className="py-3.5 px-2 text-center whitespace-nowrap">
                        {m}
                      </th>
                    ))}
                    <th className="py-3.5 px-3 text-center whitespace-nowrap">المستحق</th>
                    <th className="py-3.5 px-3 text-center whitespace-nowrap">المدفوع</th>
                    <th className="py-3.5 px-3 text-center whitespace-nowrap">المتبقي</th>
                    <th className="py-3.5 px-3 text-center whitespace-nowrap">الحالة</th>
                    {canEdit && <th className="py-3.5 px-3 text-center whitespace-nowrap">تخصيص</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredMembers.map((member) => {
                    const sub =
                      subscriptions.find(
                        (s) => s.memberId === member.id && s.year === selectedYear
                      ) ?? createDefaultSubscription(member.id, selectedYear);
                    const totals = computeMemberYearTotals(sub, activeConfig);
                    const isFutureUntouched =
                      isFutureScheduledYear(selectedYear) &&
                      toHalalas(totals.totalPaid) === 0 &&
                      !sub.months.some((m) => m === 'overdue' || m === 'partial');

                    // Get dues for this member/year
                    const memberDues = yearDues.filter((d) => d.memberId === member.id);
                    const foundingDue = memberDues.find((d) => d.type === 'founding');
                    const monthlyDuesMember = memberDues.filter((d) => d.type === 'monthly');

                    const foundingStatus = foundingDue?.status ?? 'upcoming';
                    const foundingPaid = foundingDue?.amountPaid ?? 0;

                    const yearStatusLabel =
                      toHalalas(totals.remaining) === 0 && toHalalas(totals.totalDue) > 0
                        ? 'مسدد'
                        : toHalalas(totals.totalPaid) > 0
                          ? 'مسدد جزئياً'
                          : isFutureUntouched
                            ? 'قادم'
                            : 'متأخر';

                    return (
                      <tr key={member.id} className="hover:bg-[#F8FAFC]/80 group">
                        <td className="py-3 px-3 text-center font-bold text-[#5A687A] tabular-nums whitespace-nowrap">
                          #{member.serial}
                        </td>
                        <td className="py-3 px-4 sticky right-0 bg-white group-hover:bg-[#F8FAFC] z-10 border-l border-slate-200/70 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onSelectMember(member.id)}
                            className="font-bold text-[#123B70] hover:text-[#2878C8] hover:underline cursor-pointer"
                          >
                            {member.name}
                          </button>
                          <div className="text-[10px] text-[#5A687A]">{member.groupName}</div>
                        </td>

                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-bold tabular-nums ${
                              foundingStatus === 'paid'
                                ? 'bg-[#16A36A]/10 text-[#127C51]'
                                : foundingStatus === 'partial'
                                  ? 'bg-[#E99A35]/15 text-[#A6630C]'
                                  : isFutureUntouched
                                    ? 'bg-slate-100 text-[#5A687A]'
                                    : 'bg-[#DC5555]/10 text-[#B83838]'
                            }`}
                          >
                            {formatCurrency(foundingPaid, '')}/{formatCurrency(activeConfig.foundingFee, '')}
                          </span>
                        </td>

                        {ARABIC_MONTHS.slice(0, activeConfig.monthsCount).map((month, monthIdx) => {
                          const due = monthlyDuesMember.find((d) => d.monthKey === monthIdx);
                          const status = (due?.status as MonthCellStatus) ?? (isFutureUntouched ? 'upcoming' : 'overdue');
                          const paidAmt = due?.amountPaid ?? 0;
                          return (
                            <td key={monthIdx} className="py-3 px-1.5 text-center">
                              <MonthCellBadge
                                status={status}
                                paidAmt={paidAmt}
                                monthlyFee={activeConfig.monthlyFee}
                                disabled={!canEdit}
                                onClick={() => {
                                  onNavigate?.('payments');
                                }}
                              />
                            </td>
                          );
                        })}

                        <td className="py-3 px-3 text-center font-bold text-[#172B45] tabular-nums whitespace-nowrap">
                          {formatCurrency(totals.totalDue)}
                        </td>
                        <td className="py-3 px-3 text-center font-bold text-[#127C51] tabular-nums whitespace-nowrap">
                          {formatCurrency(totals.totalPaid)}
                        </td>
                        <td
                          className={`py-3 px-3 text-center font-bold tabular-nums whitespace-nowrap ${
                            totals.remaining > 0
                              ? isFutureUntouched
                                ? 'text-[#5A687A]'
                                : 'text-[#B83838]'
                              : 'text-[#5A687A]'
                          }`}
                        >
                          {formatCurrency(totals.remaining)}
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <StatusIndicator
                            label={yearStatusLabel}
                            tone={
                              yearStatusLabel === 'مسدد'
                                ? 'success'
                                : yearStatusLabel === 'مسدد جزئياً'
                                  ? 'warning'
                                  : yearStatusLabel === 'قادم'
                                    ? 'neutral'
                                    : 'danger'
                            }
                          />
                        </td>
                        {canEdit && (
                          <td className="py-3 px-3 text-center whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => openDetailEdit(member)}
                              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg text-[#2878C8] hover:bg-[#EAF3FC] transition-colors cursor-pointer"
                              title="تعديل المبالغ الجزئية للأشهر"
                              aria-label={`تعديل مبالغ ${member.name}`}
                            >
                              <SlidersHorizontal className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Add Year Modal (Hijri & Gregorian support) */}
      <Modal
        isOpen={addYearOpen}
        onClose={() => setAddYearOpen(false)}
        title="إضافة سنة مالية جديدة"
        subtitle="تُقبل السنوات الهجرية (مثل 1447، 1448) أو الميلادية (مثل 2027) دون التأثير على السنوات السابقة"
        size="sm"
      >
        <form onSubmit={handleCreateYear} className="space-y-4">
          {yearError && (
            <div className="p-3 rounded-xl bg-[#DC5555]/10 border border-[#DC5555]/25 text-[#DC5555] text-xs font-semibold">
              {yearError}
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">
              السنة المالية (هـ أو م)
            </label>
            <input
              type="number"
              required
              min={1300}
              max={2200}
              value={newYear}
              onChange={(e) => setNewYear(Number(e.target.value) || 0)}
              placeholder="مثال: 1447 أو 2036"
              inputMode="decimal"
              className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm tabular-nums focus:outline-none focus:border-[#2878C8]"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">
              رسوم التأسيس السنوية لكل عضو (ر.س)
            </label>
            <input
              type="number"
              required
              min={0}
              step="0.01"
              value={newFoundingFee}
              onChange={(e) => setNewFoundingFee(Number(e.target.value) || 0)}
              inputMode="decimal"
              className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm tabular-nums focus:outline-none focus:border-[#2878C8]"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">
              قيمة الاشتراك الشهري (ر.س)
            </label>
            <input
              type="number"
              required
              min={0}
              step="0.01"
              value={newMonthlyFee}
              onChange={(e) => setNewMonthlyFee(Number(e.target.value) || 0)}
              inputMode="decimal"
              className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm tabular-nums focus:outline-none focus:border-[#2878C8]"
            />
          </div>

          <div className="p-3 rounded-xl bg-[#EAF3FC] text-xs text-[#123B70] flex items-center justify-between">
            <span>إجمالي الاشتراك السنوي المتوقع للعضو:</span>
            <strong className="tabular-nums">
              {formatCurrency(
                roundCurrency(
                  (Number.isFinite(newFoundingFee) ? newFoundingFee : 0) +
                    (Number.isFinite(newMonthlyFee) ? newMonthlyFee : 0) * 12
                )
              )}
            </strong>
          </div>

          <div className="pt-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setAddYearOpen(false)}
              className="w-full sm:w-auto min-h-[44px] px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-sm font-semibold text-[#172B45] inline-flex items-center justify-center cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-sm font-semibold text-white inline-flex items-center justify-center cursor-pointer"
            >
              إضافة السنة
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Current Year Fees Modal */}
      <Modal
        isOpen={editYearOpen}
        onClose={() => setEditYearOpen(false)}
        title={`تعديل رسوم السنة المالية ${activeConfig.year}`}
        subtitle="التعديل يقتصر على هذه السنة فقط ولا يغيّر حسابات السنوات السابقة"
        size="sm"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onUpdateYearConfig({
              year: activeConfig.year,
              foundingFee: Math.max(0, editFoundingFee),
              monthlyFee: Math.max(0, editMonthlyFee),
              monthsCount: activeConfig.monthsCount ?? 12,
            });
            setEditYearOpen(false);
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">
              رسوم التأسيس السنوية (ر.س)
            </label>
            <input
              type="number"
              required
              min={0}
              step="0.01"
              value={editFoundingFee}
              onChange={(e) => {
                isEditingYearFeesRef.current = true;
                setEditFoundingFee(Number(e.target.value) || 0);
              }}
              onBlur={() => { isEditingYearFeesRef.current = false; }}
              inputMode="decimal"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm tabular-nums focus:outline-none focus:border-[#2878C8]"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#172B45] mb-1.5">
              قيمة الاشتراك الشهري (ر.س)
            </label>
            <input
              type="number"
              required
              min={0}
              step="0.01"
              value={editMonthlyFee}
              onChange={(e) => {
                isEditingYearFeesRef.current = true;
                setEditMonthlyFee(Number(e.target.value) || 0);
              }}
              onBlur={() => { isEditingYearFeesRef.current = false; }}
              inputMode="decimal"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm tabular-nums focus:outline-none focus:border-[#2878C8]"
            />
          </div>
          <div className="pt-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setEditYearOpen(false)}
              className="w-full sm:w-auto min-h-[44px] px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-sm font-semibold text-[#172B45] inline-flex items-center justify-center cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-sm font-semibold text-white inline-flex items-center justify-center cursor-pointer"
            >
              حفظ الرسوم
            </button>
          </div>
        </form>
      </Modal>

      {/* Detailed Partial Amounts Modal per Member-Year */}
      <Modal
        isOpen={Boolean(detailEditMember)}
        onClose={() => setDetailEditMember(null)}
        title={`تعديل تفاصيل اشتراك ${detailEditMember?.name ?? ''}`}
        subtitle={`السنة المالية ${selectedYear} — يمكن إدخال مبلغ جزئي دقيق لكل شهر أو لرسوم التأسيس`}
        size="lg"
      >
        {detailEditMember && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onUpdateSubscriptionDetails(
                detailEditMember.id,
                selectedYear,
                Math.min(activeConfig.foundingFee, Math.max(0, detailFoundingPaid)),
                detailMonthAmounts.map((v) =>
                  Math.min(activeConfig.monthlyFee, Math.max(0, roundCurrency(v)))
                )
              );
              setDetailEditMember(null);
            }}
            className="space-y-4"
          >
            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-1.5">
                المدفوع من رسوم التأسيس (الحد الأقصى {formatCurrency(activeConfig.foundingFee)})
              </label>
              <input
                type="number"
                min={0}
                max={activeConfig.foundingFee}
                step="0.01"
                value={detailFoundingPaid}
                onChange={(e) => setDetailFoundingPaid(Number(e.target.value) || 0)}
                inputMode="decimal"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm font-bold tabular-nums focus:outline-none focus:border-[#2878C8]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#172B45] mb-2">
                المبالغ المدفوعة للأشهر (الحد الأقصى للشهر: {formatCurrency(activeConfig.monthlyFee)})
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                {ARABIC_MONTHS.map((m, idx) => (
                  <div key={m} className="p-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200">
                    <div className="text-[11px] font-bold text-[#172B45] mb-1">{m}</div>
                    <input
                      type="number"
                      min={0}
                      max={activeConfig.monthlyFee}
                      step="0.01"
                      value={detailMonthAmounts[idx] ?? 0}
                      onChange={(e) => {
                        const next = [...detailMonthAmounts];
                        next[idx] = Number(e.target.value) || 0;
                        setDetailMonthAmounts(next);
                      }}
                      inputMode="decimal"
                      className="w-full min-h-[40px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-bold tabular-nums focus:outline-none focus:border-[#2878C8]"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDetailEditMember(null)}
                className="w-full sm:w-auto min-h-[44px] px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-sm font-semibold text-[#172B45] inline-flex items-center justify-center cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[#2878C8] hover:bg-[#123B70] text-sm font-semibold text-white inline-flex items-center justify-center cursor-pointer"
              >
                اعتماد المبالغ
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}