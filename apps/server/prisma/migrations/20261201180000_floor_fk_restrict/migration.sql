-- A floor with doctors or screens must not be deleted (task 2.4): the API checks and answers
-- 409 floor_in_use, and the database refuses the race instead of silently nulling the reference.
ALTER TABLE "Doctor" DROP CONSTRAINT "Doctor_floorId_fkey";
ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_floorId_fkey" FOREIGN KEY ("floorId") REFERENCES "Floor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Screen" DROP CONSTRAINT "Screen_floorId_fkey";
ALTER TABLE "Screen" ADD CONSTRAINT "Screen_floorId_fkey" FOREIGN KEY ("floorId") REFERENCES "Floor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
