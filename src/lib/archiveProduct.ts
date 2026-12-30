import { supabase } from '@/integrations/supabase/client';

/** Catalog removal never deletes rows, variations, inventory or media. */
export async function archiveProduct(
  client: Pick<typeof supabase, 'from'>,
  productId: string,
  removedAt = new Date().toISOString(),
) {
  const { error } = await client.from('products')
    .update({ deleted_at: removedAt }).eq('id', productId).select('id').single();
  if (error) throw error;
}
