<?php

namespace App\Actions\Finance;

use App\Models\User;
use App\Support\Authorization\MembershipAuthorization;
use App\Support\Tenancy\TenantContext;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;

/**
 * NOT WIRED (SYS5-LAR-005): this action is intentionally orphaned.
 * It references the 'journals' table and the clothhub_post_journal() function,
 * which exist only in the full reference accounting schema — no migration in
 * this starter schema creates them. There is no route, OpenAPI operation or
 * scheduler job that reaches this class, and none may be added until a
 * migration brings the journals/fiscal-period schema into the services API.
 * The file is retained because the v3.11 closure validator
 * (tools/validate_v311_closure.py) requires the finance action inventory to
 * exist, and the permission catalog entries remain reserved for the future
 * wired journal engine.
 */

/** Calls the database-enforced posting boundary; finance tables exist in the full reference schema. */
final class PostJournal
{
    public function __construct(
        private readonly TenantContext $tenantContext,
        private readonly MembershipAuthorization $authorization,
    ) {}

    public function execute(User $actor, string $journalId): string
    {
        $tenantId = $this->tenantContext->id();
        if ($tenantId === null || ! $this->authorization->allows($actor, 'finance.journals.post')) {
            throw new AuthorizationException('Journal posting is not authorized for this tenant.');
        }
        return DB::transaction(function () use ($tenantId, $journalId): string {
            $journal = DB::table('journals')->where('tenant_id',$tenantId)->where('id',$journalId)->lockForUpdate()->first();
            if ($journal === null) { throw new NotFoundHttpException('Journal not found.'); }
            if ($journal->status === 'posted') { return (string) $journal->id; } // Idempotent retry.
            if ($journal->status !== 'draft') { throw new ConflictHttpException('Only draft journals can be posted.'); }
            DB::selectOne('select public.clothhub_post_journal(?,?) as posted', [$tenantId, $journalId]);
            return (string) $journalId;
        }, 3);
    }
}
