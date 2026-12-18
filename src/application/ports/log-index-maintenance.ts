/** Maintenance of the read-model projection. Used by reindex to rebuild a closed day without duplicates. */
export interface LogIndexMaintenance {
  /**
   * Deletes every projected document whose receivedAt falls on the given UTC day, in [day, day + 1).
   * @param date UTC day in YYYY-MM-DD
   * @returns how many documents were deleted
   */
  purgeReceivedOn(date: string): Promise<number>;
}
